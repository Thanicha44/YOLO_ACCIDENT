import cv2
import time
import os
import base64
import threading
from datetime import datetime

from flask import jsonify
from db import get_conn,put_conn
from yolo_model import model
from config import SNAPSHOT_DIR


# ===== Stream Cache =====
stream_cache = {}
cache_lock   = threading.Lock()

# ===== Camera ID Cache =====
camera_id_cache = {}


def get_camera_id(camera_name: str, stream_url: str = "") -> int | None:
    """ดึง camera_id จาก DB โดยใช้ชื่อ"""
    if camera_name in camera_id_cache:
        return camera_id_cache[camera_name]
    conn = get_conn()
    if not conn:
        return None
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM cameras WHERE name = %s", (camera_name,))
            row = cur.fetchone()
            if row:
                camera_id_cache[camera_name] = row[0]
                return row[0]
            # ถ้าไม่มีให้ insert ใหม่
            cur.execute(
                "INSERT INTO cameras (name, stream_url, lat, lng) VALUES (%s, %s, 0, 0) RETURNING id",
                (camera_name, stream_url)
            )
            new_id = cur.fetchone()[0]
            conn.commit()
            camera_id_cache[camera_name] = new_id
            return new_id
    except Exception as e:
        print(f"DB camera error: {e}")
        conn.rollback()
        return None
    finally:
        put_conn(conn)


def save_detections_to_db(detections, camera_name, camera_id, inference_ms):
    """บันทึก detections ลง DB (แบบ async เพื่อไม่ block response)"""
    def _save():
        conn = get_conn()
        if not conn:
            return
        try:
            with conn.cursor() as cur:
                # บันทึกแต่ละ detection
                for det in detections:
                    cur.execute("""
                        INSERT INTO detections
                            (camera_id, camera_name, class_name, confidence,
                             bbox_x1, bbox_y1, bbox_x2, bbox_y2, inference_ms)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """, (
                        camera_id, camera_name,
                        det["class_name"], det["confidence"],
                        det["bbox"]["x1"], det["bbox"]["y1"],
                        det["bbox"]["x2"], det["bbox"]["y2"],
                        inference_ms
                    ))
            conn.commit()
        except Exception as e:
            print(f"DB save error: {e}")
            conn.rollback()
        finally:
            put_conn(conn)

    threading.Thread(target=_save, daemon=True).start()


def save_accident_to_db(detections, camera_name, camera_id, annotated_frame, class_counts):
    """บันทึก accident + snapshot ลง DB"""
    def _save():
        conn = get_conn()
        if not conn:
            return
        try:
            # บันทึกภาพ snapshot ลงไฟล์
            ts        = datetime.now().strftime("%Y%m%d_%H%M%S")
            safe_name = camera_name.replace(" ", "_").replace("/", "-")[:50]
            filename  = f"{safe_name}_{ts}.jpg"
            filepath  = os.path.join(SNAPSHOT_DIR, filename)

            if annotated_frame is not None:
                cv2.imwrite(filepath, annotated_frame)

            # แปลงภาพเป็น base64 สำหรับเก็บใน DB
            snap_b64 = None
            if annotated_frame is not None:
                _, buf    = cv2.imencode(".jpg", annotated_frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
                snap_b64  = base64.b64encode(buf).decode()

            with conn.cursor() as cur:
                accident_classes = [k for k in class_counts if "accident" in k]
                for acc_class in accident_classes:
                    # หา confidence สูงสุดของ class นั้น
                    conf = max(
                        (d["confidence"] for d in detections if d["class_name"] == acc_class),
                        default=0.0
                    )
                    cur.execute("""
                        INSERT INTO accidents
                            (camera_id, camera_name, accident_type, confidence,
                             snapshot_path, snapshot_base64)
                        VALUES (%s, %s, %s, %s, %s, %s)
                    """, (
                        camera_id, camera_name, acc_class, conf,
                        filepath, snap_b64
                    ))
            conn.commit()
            print(f"💾 บันทึก accident: {camera_name} | {accident_classes} | {filepath}")
        except Exception as e:
            print(f"DB accident error: {e}")
            conn.rollback()
        finally:
            put_conn(conn)

    threading.Thread(target=_save, daemon=True).start()


# ===== ดึง frame จาก HLS URL =====
def get_frame_from_url(url: str):
    with cache_lock:
        now   = time.time()
        entry = stream_cache.get(url)

        if entry and entry["frame"] is not None and (now - entry["ts"]) < 2.0:
            return entry["frame"].copy()

        if not entry or entry.get("cap") is None:
            cap = cv2.VideoCapture(url)
            stream_cache[url] = {"frame": None, "ts": 0, "cap": cap}
        else:
            cap = entry["cap"]

        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        ret, frame = cap.read()

        if ret and frame is not None:
            stream_cache[url]["frame"] = frame
            stream_cache[url]["ts"]    = time.time()
            return frame.copy()
        else:
            cap.release()
            cap = cv2.VideoCapture(url)
            stream_cache[url]["cap"] = cap
            ret, frame = cap.read()
            if ret and frame is not None:
                stream_cache[url]["frame"] = frame
                stream_cache[url]["ts"]    = time.time()
                return frame.copy()
    return None


# ===== รัน YOLO + บันทึก DB =====
def _run_yolo(frame, conf, camera_name="unknown", stream_url=""):
    t0      = time.time()
    results = model(frame, conf=conf, verbose=False)[0]
    ms      = round((time.time() - t0) * 1000, 1)

    detections = []
    for box in results.boxes:
        x1, y1, x2, y2 = [round(v) for v in box.xyxy[0].tolist()]
        cls_id = int(box.cls[0])
        detections.append({
            "class_id":   cls_id,
            "class_name": model.names[cls_id],
            "confidence": round(float(box.conf[0]), 3),
            "bbox": {"x1": x1, "y1": y1, "x2": x2, "y2": y2,
                     "width": x2-x1, "height": y2-y1}
        })

    class_counts = {}
    for d in detections:
        class_counts[d["class_name"]] = class_counts.get(d["class_name"], 0) + 1

    has_accident = any("accident" in k for k in class_counts)

    # annotated frame
    annotated = results.plot()
    _, buf    = cv2.imencode(".jpg", annotated, [cv2.IMWRITE_JPEG_QUALITY, 80])
    ann_b64   = base64.b64encode(buf).decode()

    # บันทึก DB แบบ async
    if detections:
        cam_id = get_camera_id(camera_name, stream_url)
        save_detections_to_db(detections, camera_name, cam_id, ms)

        # ถ้าพบ accident → บันทึก snapshot
        if has_accident:
            save_accident_to_db(detections, camera_name, cam_id, annotated, class_counts)

    return jsonify({
        "success":         True,
        "detections":      detections,
        "count":           len(detections),
        "class_counts":    class_counts,
        "has_accident":    has_accident,
        "inference_ms":    ms,
        "annotated_image": f"data:image/jpeg;base64,{ann_b64}",
        "frame_width":     int(frame.shape[1]),
        "frame_height":    int(frame.shape[0])
    })