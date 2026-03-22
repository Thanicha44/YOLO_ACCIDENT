from ultralytics import YOLO
from config import MODEL_PATH

print("🔄 กำลังโหลด YOLOv11n model (best.pt)...")

model = YOLO(MODEL_PATH)
print(f"✅ โหลด model สำเร็จ! Classes: {model.names}")