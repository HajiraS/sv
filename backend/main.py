from dotenv import load_dotenv
load_dotenv()

import asyncio
import base64
import io
import json

import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image
from ultralytics import YOLO

# These are only needed for the "Form Sentence" (LLM + TTS) feature. Importing
# them inside a try/except means the recognition pipeline still works even if
# these packages aren't installed yet - you'll only get an error if you
# actually try to use the sentence-formation feature.
try:
    from groq import Groq
    import edge_tts
except ImportError as e:
    Groq = None
    edge_tts = None
    print(f"[warning] LLM/TTS packages not installed yet ({e}) - "
          "recognition will work, but 'Form Sentence' will fail until you "
          "run: pip install groq edge-tts")

app = FastAPI(title="ISL Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- Loaded once at startup, not per-request/per-message ---
model = YOLO("models/best.onnx", task="classify")

# Created lazily (on first actual use) rather than at import time, so the
# recognition pipeline works independently of whether GROQ_API_KEY is set yet
# - only clicking "Form Sentence" requires it. edge-tts needs no client or
# credentials at all - it's called directly, no setup required.
_groq_client = None

# Free-tier hosted model via Groq - https://console.groq.com/docs/models
SENTENCE_MODEL = "llama-3.3-70b-versatile"

# edge-tts voice names per language - see https://github.com/rany2/edge-tts
# (run `edge-tts --list-voices` to see the full catalog / alternatives)
EDGE_VOICES = {
    "en-IN": "en-IN-NeerjaNeural",
    "hi-IN": "hi-IN-SwaraNeural",
    "kn-IN": "kn-IN-SapnaNeural",
    "ta-IN": "ta-IN-PallaviNeural",
}


def get_groq_client():
    global _groq_client
    if _groq_client is None:
        _groq_client = Groq()  # reads GROQ_API_KEY from env
    return _groq_client


# Human-readable names for the prompt - the LLM needs "Hindi", not "hi-IN"
LANGUAGE_NAMES = {
    "en-IN": "English",
    "hi-IN": "Hindi",
    "kn-IN": "Kannada",
    "ta-IN": "Tamil",
}


def words_to_sentence(word_sequence: list[str], language_code: str = "en-IN") -> str:
    """Turn an ordered list of recognized ISL sign-words into one natural sentence,
    written directly in the target language - not translated after the fact."""
    language_name = LANGUAGE_NAMES.get(language_code, "English")
    prompt = (
        f"Convert these signed words (in order) into one natural, grammatically "
        f"correct sentence written in {language_name}. Words: {', '.join(word_sequence)}\n"
        f"Return ONLY the sentence in {language_name} - no English translation, "
        f"no transliteration, no explanation, nothing else."
    )
    response = get_groq_client().chat.completions.create(
        model=SENTENCE_MODEL,
        max_tokens=150,
        messages=[{"role": "user", "content": prompt}],
    )
    return response.choices[0].message.content.strip()

async def synthesize_speech(text: str, language_code: str = "en-IN") -> bytes:
    """Return raw MP3 bytes for the given text/language, using edge-tts.

    Unlike the Google Cloud version, this is natively async (edge-tts streams
    audio over a websocket internally) so it's awaited directly rather than
    run through asyncio.to_thread.
    """
    voice = EDGE_VOICES.get(language_code, EDGE_VOICES["en-IN"])
    communicate = edge_tts.Communicate(text, voice)

    audio_chunks = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio_chunks.extend(chunk["data"])

    return bytes(audio_chunks)


@app.get("/")
def root():
    return {"message": "ISL Backend is running"}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    print("Client connected")

    try:
        while True:
            raw = await websocket.receive_text()

            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_text(json.dumps({
                    "status": "error",
                    "message": "Message must be JSON with a 'type' field.",
                }))
                continue

            msg_type = message.get("type")

            if msg_type == "frame":
                await handle_frame(websocket, message)
            elif msg_type == "form_sentence":
                await handle_form_sentence(websocket, message)
            else:
                await websocket.send_text(json.dumps({
                    "status": "error",
                    "message": f"Unknown message type: {msg_type!r}",
                }))

    except WebSocketDisconnect:
        print("Client disconnected")


async def handle_frame(websocket: WebSocket, message: dict):
    """Per-frame sign recognition - same logic as before, now under type='frame'."""
    data_url = message.get("data", "")

    try:
        header, encoded = data_url.split(",", 1)
        image_bytes = base64.b64decode(encoded)
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception as e:
        print(
            "Failed to decode frame:", e,
            "| header:", data_url[:40],
            "| total data_url length:", len(data_url),
            "| decoded byte count:", len(image_bytes) if 'image_bytes' in dir() else 'N/A',
        )
        return

    try:
        image_np = np.array(image)
        results = model.predict(image_np, verbose=False)
        probs = results[0].probs
        predicted_class = model.names[probs.top1]
        confidence = float(probs.top1conf)

        response = {
            "type": "prediction",
            "status": "success",
            "prediction": predicted_class,
            "confidence": round(confidence, 3),
        }
    except Exception as e:
        print("Inference failed:", e)
        response = {"type": "prediction", "status": "error", "message": str(e)}

    await websocket.send_text(json.dumps(response))


async def handle_form_sentence(websocket: WebSocket, message: dict):
    """Word buffer -> LLM grammar correction (in target language) -> TTS audio."""
    words = message.get("words", [])
    language_code = message.get("language_code", "en-IN")

    if not words:
        await websocket.send_text(json.dumps({
            "type": "sentence",
            "status": "error",
            "message": "No words provided.",
        }))
        return

    try:
        sentence = await asyncio.to_thread(words_to_sentence, words, language_code)
        audio_bytes = await synthesize_speech(sentence, language_code)

        response = {
            "type": "sentence",
            "status": "success",
            "sentence": sentence,
            "audio_base64": base64.b64encode(audio_bytes).decode("utf-8"),
        }
    except Exception as e:
        print("Sentence formation failed:", e)
        response = {"type": "sentence", "status": "error", "message": str(e)}

    await websocket.send_text(json.dumps(response))