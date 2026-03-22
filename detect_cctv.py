"""
detect_cctv.py - ดึงภาพจาก RTSP/HTTP stream แล้วส่งไป yolo_server
ใช้สำหรับทดสอบ detection ผ่าน terminal โดยตรง
"""

import cv2
import requests
import base64
import json
import argparse
import time

YOLO_SERVER = "http://localhost:5001"

def capture_and_detect(source, conf=0.35, interval=1.0, show_window=True):
    """
    source: RTSP URL หรือ HTTP stream URL หรือ 0 สำหรับ webcam
    """
    print(f"🎥 เปิด stream: {source}")
    cap = cv2.VideoCapture(source)

    if not cap.isOpened():
        print("❌ ไม่สามารถเปิด stream ได้")
        return

    print(f"✅ stream เปิดแล้ว | ส่ง detection ทุก {interval}s | conf={conf}")
    print("กด Q เพื่อออก")

    last_detect_time = 0
    last_result = None

    while True:
        ret, frame = cap.read()
        if not ret:
            print("⚠️ ไม่สามารถอ่าน frame ได้ - ลองเชื่อมต่อใหม่...")
            time.sleep(2)
            cap.release()
            cap = cv2.VideoCapture(source)
            continue

        now = time.time()

        # ส่ง detection ตาม interval
        if now - last_detect_time >= interval:
            last_detect_time = now

            # แปลง frame เป็น base64
            _, buffer = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
            img_b64 = base64.b64encode(buffer).decode("utf-8")

            try:
                res = requests.post(
                    f"{YOLO_SERVER}/detect",
                    json={"image": img_b64, "conf": conf},
                    timeout=10
                )
                data = res.json()

                if data.get("success"):
                    last_result = data
                    print(f"[{time.strftime('%H:%M:%S')}] "
                          f"พบ {data['count']} วัตถุ | "
                          f"{json.dumps(data['class_counts'], ensure_ascii=False)} | "
                          f"{data['inference_ms']}ms")

            except Exception as e:
                print(f"❌ Error: {e}")

        # วาด bbox บน frame
        if show_window and last_result:
            for det in last_result.get("detections", []):
                b = det["bbox"]
                cv2.rectangle(frame, (b["x1"], b["y1"]), (b["x2"], b["y2"]), (0, 255, 0), 2)
                label = f"{det['class_name']} {det['confidence']:.2f}"
                cv2.putText(frame, label, (b["x1"], b["y1"] - 8),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)

        if show_window:
            cv2.imshow("CCTV YOLO Detection", frame)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break

    cap.release()
    if show_window:
        cv2.destroyAllWindows()

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="CCTV YOLO Detection")
    parser.add_argument("--source", default="0", help="RTSP URL หรือ 0 สำหรับ webcam")
    parser.add_argument("--conf", type=float, default=0.35, help="Confidence threshold")
    parser.add_argument("--interval", type=float, default=1.0, help="Detection interval (วินาที)")
    parser.add_argument("--no-window", action="store_true", help="ไม่แสดงหน้าต่าง")
    args = parser.parse_args()

    source = int(args.source) if args.source == "0" else args.source
    capture_and_detect(source, args.conf, args.interval, not args.no_window)