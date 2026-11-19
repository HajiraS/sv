"""
Standalone Edge TTS check. Run it with the SAME Python environment as the backend:

    python tts_test.py

It does not touch the app. It tells you whether Edge TTS itself works from this
machine, and if not, the exact error. MP3 files are saved to ./tts_test_out/.
"""
import asyncio
import datetime
import importlib.metadata as md
import platform
import sys
import time
from pathlib import Path

try:
    import edge_tts
except ImportError as e:
    print(f"edge-tts is not installed in this environment: {e}")
    print("Run: pip install edge-tts")
    sys.exit(1)

VOICES = {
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

SAMPLES = {
    "en-IN": "Hello, how are you today?",
    "hi-IN": "नमस्ते, आप कैसे हैं?",
    "bn-IN": "নমস্কার, আপনি কেমন আছেন?",
    "ta-IN": "வணக்கம், நீங்கள் எப்படி இருக்கிறீர்கள்?",
    "te-IN": "నమస్కారం, మీరు ఎలా ఉన్నారు?",
    "kn-IN": "ನಮಸ್ಕಾರ, ನೀವು ಹೇಗಿದ್ದೀರಿ?",
    "ml-IN": "നമസ്കാരം, സുഖമാണോ?",
    "mr-IN": "नमस्कार, तुम्ही कसे आहात?",
    "gu-IN": "નમસ્તે, તમે કેમ છો?",
    "ur-IN": "السلام علیکم، آپ کیسے ہیں؟",
}


async def synth(text, voice):
    audio = bytearray()
    async for chunk in edge_tts.Communicate(text, voice).stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
    return bytes(audio)


async def main():
    print("=== Environment ===")
    print("edge-tts version :", md.version("edge-tts"))
    print("Python           :", sys.version.split()[0], "on", platform.platform())
    print("System clock UTC :", datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
          " <- compare with the real UTC time; a wrong clock causes HTTP 403")

    print("\n=== 1. Can we reach the service and list voices? ===")
    available = None
    try:
        voices = await edge_tts.list_voices()
        available = {v["ShortName"] for v in voices}
        print(f"OK - the service lists {len(available)} voices")
        for code, voice in VOICES.items():
            if voice not in available:
                print(f"  MISSING on the server: {voice}  (the app's voice name for {code} no longer exists)")
    except Exception as e:
        print(f"FAILED: {type(e).__name__}: {e}")

    print("\n=== 2. Generate speech for each language the app offers ===")
    out_dir = Path("tts_test_out")
    out_dir.mkdir(exist_ok=True)
    ok = 0
    for code, voice in VOICES.items():
        t0 = time.time()
        try:
            data = await asyncio.wait_for(synth(SAMPLES[code], voice), timeout=30)
            if not data:
                print(f"  {code}  FAIL  no audio bytes returned")
                continue
            (out_dir / f"{code}.mp3").write_bytes(data)
            print(f"  {code}  OK    {len(data):>7} bytes in {time.time() - t0:.1f}s  -> tts_test_out/{code}.mp3")
            ok += 1
        except Exception as e:
            print(f"  {code}  FAIL  {type(e).__name__}: {e}")
        await asyncio.sleep(1)  # be gentle: hammering the service can trigger rate limiting

    print(f"\n{ok}/{len(VOICES)} languages worked.")
    print("Play one of the saved MP3 files to confirm it sounds right.")


asyncio.run(main())
