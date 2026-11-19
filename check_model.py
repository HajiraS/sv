import onnxruntime as ort

session = ort.InferenceSession("backend/models/best.onnx")

print("=== INPUTS ===")
for inp in session.get_inputs():
    print("name:", inp.name, "shape:", inp.shape, "type:", inp.type)

print("=== OUTPUTS ===")
for out in session.get_outputs():
    print("output name:", out.name, "shape:", out.shape)