import os
"""
เก็บค่าการตั้งค่าของโปรแกรม
ค่าการเชื่อมต่อฐานข้อมูล
ค่าการตั้งค่า Server
พาธไฟล์ / โฟลเดอร์
ค่าที่เกี่ยวกับ AI
API Key หรือ Token
"""

DB_CONFIG = {
    "host":     "localhost",
    "port":     5432,
    "database": "camera_management",
    "user":     "postgres",
    "password": "6533802240"          # ← เปลี่ยนเป็น password ของคุณ
}
SNAPSHOT_DIR = "snapshots"      # โฟลเดอร์เก็บภาพ
os.makedirs(SNAPSHOT_DIR, exist_ok=True)

SNAPSHOT_DIR = "snapshots"
MODEL_PATH = "best.pt"