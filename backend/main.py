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

try:
    from groq import Groq
    import edge_tts
except ImportError as e:
    Groq = None
    edge_tts = None
    print(f"[warning] LLM/TTS packages not installed yet ({e}) - "
          "recognition will work, but sentence/speech features will fail until you "
          "run: pip install groq edge-tts")

app = FastAPI(title="ISL Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

model = YOLO("models/best.onnx", task="classify")

_groq_client = None
SENTENCE_MODEL = "llama-3.3-70b-versatile"

EDGE_VOICES = {
    "en-IN": "en-IN-NeerjaNeural",
    "hi-IN": "hi-IN-SwaraNeural",
    "bn-IN": "bn-IN-TanishaaNeural",
    "ta-IN": "ta-IN-PallaviNeural",
    "te-IN": "te-IN-ShrutiNeural",
    "kn-IN": "kn-IN-SapnaNeural",
    "ml-IN": "ml-IN-SobhanaNeural",
    "mr-IN": "mr-IN-AarohiNeural",
    "gu-IN": "gu-IN-DhwaniNeural",
    "ur-IN": "ur-IN-GulNeural",
}

LANGUAGE_NAMES = {
    "en-IN": "English",
    "hi-IN": "Hindi",
    "bn-IN": "Bengali",
    "ta-IN": "Tamil",
    "te-IN": "Telugu",
    "kn-IN": "Kannada",
    "ml-IN": "Malayalam",
    "mr-IN": "Marathi",
    "gu-IN": "Gujarati",
    "ur-IN": "Urdu",
}


def get_groq_client():
    global _groq_client
    if _groq_client is None:
        _groq_client = Groq()
    return _groq_client


def words_to_sentence(word_sequence: list[str], language_code: str = "en-IN") -> str:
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


# ONE route definition only - this was previously duplicated, which caused the
# old (broken) handler to silently shadow this one.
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
            elif msg_type == "get_sentence":
                await handle_get_sentence(websocket, message)
            elif msg_type == "get_speech":
                await handle_get_speech(websocket, message)
            else:
                await websocket.send_text(json.dumps({
                    "status": "error",
                    "message": f"Unknown message type: {msg_type!r}",
                }))

    except WebSocketDisconnect:
        print("Client disconnected")


async def handle_frame(websocket: WebSocket, message: dict):
    data_url = message.get("data", "")

    try:
        header, encoded = data_url.split(",", 1)
        image_bytes = base64.b64decode(encoded)
        image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception as e:
        print("Failed to decode frame:", e)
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


async def handle_get_sentence(websocket: WebSocket, message: dict):
    words = message.get("words", [])
    language_code = message.get("language_code", "en-IN")

    if not words:
        await websocket.send_text(json.dumps({
            "type": "sentence_result", "status": "error", "message": "No words provided.",
        }))
        return

    try:
        sentence = await asyncio.to_thread(words_to_sentence, words, language_code)
        response = {"type": "sentence_result", "status": "success", "sentence": sentence}
    except Exception as e:
        print("Sentence generation failed:", e)
        response = {"type": "sentence_result", "status": "error", "message": str(e)}

    await websocket.send_text(json.dumps(response))


async def handle_get_speech(websocket: WebSocket, message: dict):
    text = message.get("text", "")
    language_code = message.get("language_code", "en-IN")

    if not text:
        await websocket.send_text(json.dumps({
            "type": "speech_result", "status": "error", "message": "No text provided.",
        }))
        return

    try:
        audio_bytes = await synthesize_speech(text, language_code)
        response = {
            "type": "speech_result",
            "status": "success",
            "audio_base64": base64.b64encode(audio_bytes).decode("utf-8"),
        }
    except Exception as e:
        print("Speech synthesis failed:", e)
        response = {"type": "speech_result", "status": "error", "message": str(e)}

    await websocket.send_text(json.dumps(response))