import asyncio
import base64
import io
import websockets
from PIL import Image
 
def make_fake_frame_b64():
    # A genuine (tiny, meaningless) JPEG - just needs to be valid image bytes
    # so main.py's PIL decode step succeeds and the model actually runs.
    img = Image.new("RGB", (224, 224), color=(120, 160, 200))
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    encoded = base64.b64encode(buf.getvalue()).decode("utf-8")
    return f"data:image/jpeg;base64,{encoded}"
 
async def test():
    async with websockets.connect("ws://localhost:8001/ws") as ws:
        await ws.send(make_fake_frame_b64())
        response = await ws.recv()
        print("Received:", response)
 
asyncio.run(test())

