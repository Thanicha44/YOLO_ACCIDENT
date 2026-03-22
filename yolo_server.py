"""
yolo_server.py - YOLO Detection Server + PostgreSQL
เก็บ: detections, accidents, snapshot
"""
from typing import Any

from flask import Flask, request, jsonify
from flask_cors import CORS
import base64, cv2, numpy as np
from ultralytics import YOLO
import time, threading, os, json
from datetime import datetime
import psycopg2
from psycopg2.extras import RealDictCursor
import psycopg2.pool

app = Flask(__name__)
CORS(app)

# ===== Config =====
DB_CONFIG = {
    "host":     "localhost",
    "port":     5432,
    "database": "camera_management",
    "user":     "postgres",
    "password": "6533802240"          # ← เปลี่ยนเป็น password ของคุณ
}
SNAPSHOT_DIR = "snapshots"      # โฟลเดอร์เก็บภาพ
os.makedirs(SNAPSHOT_DIR, exist_ok=True)

# ===== DB Connection Pool =====
try:
    db_pool = psycopg2.pool.ThreadedConnectionPool(2, 10, **DB_CONFIG)
    print("✅ เชื่อมต่อ PostgreSQL สำเร็จ!")
except Exception as e:
    print(f"❌ เชื่อมต่อ PostgreSQL ไม่ได้: {e}")
    db_pool = None

def get_conn():
    if db_pool:
        return db_pool.getconn()
    return None

def put_conn(conn):
    if db_pool and conn:
        db_pool.putconn(conn)

# ===== โหลด YOLO Model =====
print("🔄 กำลังโหลด YOLOv11n model (best.pt)...")
model = YOLO("best.pt")
print(f"✅ โหลด model สำเร็จ! Classes: {model.names}")

# ===== Stream Cache =====
stream_cache: dict[Any, Any] = {}
cache_lock   = threading.Lock()

# ===== Camera ID Cache (ชื่อ → id) =====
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


def save_detections_to_db(detections, camera_name, camera_id, inference_ms, class_counts, has_accident):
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
        save_detections_to_db(detections, camera_name, cam_id, ms, class_counts, has_accident)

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


# ===== API Endpoints =====

@app.route("/detect_url", methods=["POST"])
def detect_url():
    data        = request.get_json()
    url         = data.get("url", "")
    conf        = float(data.get("conf", 0.35))
    camera_name = data.get("camera_name", "unknown")

    if not url:
        return jsonify({"error": "ไม่มี url"}), 400

    frame = get_frame_from_url(url)
    if frame is None:
        return jsonify({"success": False, "error": "ดึง stream ไม่ได้"}), 200

    return _run_yolo(frame, conf, camera_name, url)


@app.route("/detect", methods=["POST"])
def detect():
    data     = request.get_json()
    img_data = data.get("image", "")
    conf     = float(data.get("conf", 0.35))
    camera_name = data.get("camera_name", "unknown")

    if "," in img_data:
        img_data = img_data.split(",")[1]
    nparr = np.frombuffer(base64.b64decode(img_data), np.uint8)
    frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if frame is None:
        return jsonify({"error": "อ่านภาพไม่ได้"}), 400

    return _run_yolo(frame, conf, camera_name)


@app.route("/status")
def status():
    db_ok = db_pool is not None
    return jsonify({
        "status":      "online",
        "model":       "YOLOv11n (best.pt)",
        "classes":     model.names,
        "num_classes": len(model.names),
        "db_connected": db_ok
    })


@app.route("/close_stream", methods=["POST"])
def close_stream():
    url = request.get_json().get("url", "")
    with cache_lock:
        if url in stream_cache:
            try: stream_cache[url]["cap"].release()
            except: pass
            del stream_cache[url]
    return jsonify({"ok": True})


# ===== DB Query Endpoints =====

@app.route("/db/accidents")
def db_accidents():
    """ดึงรายการอุบัติเหตุล่าสุด"""
    limit = request.args.get("limit", 50)
    conn  = get_conn()
    if not conn:
        return jsonify({"error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT id, camera_name, accident_type, confidence,
                       occurred_at, snapshot_path, resolved
                FROM accidents
                ORDER BY occurred_at DESC
                LIMIT %s
            """, (limit,))
            rows = cur.fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        put_conn(conn)


@app.route("/db/detections")
def db_detections():
    """ดึง detections ล่าสุด สรุปต่อกล้อง+วินาที แทน detection_summary"""
    limit       = request.args.get("limit", 100)
    camera_name = request.args.get("camera", None)
    conn        = get_conn()
    if not conn:
        return jsonify({"error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if camera_name:
                cur.execute("""
                    SELECT
                        camera_id,
                        camera_name,
                        COUNT(*)                                        AS total_objects,
                        jsonb_object_agg(class_name, class_cnt)         AS class_counts,
                        BOOL_OR(class_name LIKE '%%accident%%')         AS has_accident,
                        ROUND(AVG(inference_ms)::NUMERIC, 1)            AS inference_ms,
                        DATE_TRUNC('second', detected_at)               AS summarized_at
                    FROM (
                        SELECT *,
                            COUNT(*) OVER (
                                PARTITION BY camera_id, class_name,
                                DATE_TRUNC('second', detected_at)
                            ) AS class_cnt
                        FROM detections
                        WHERE camera_name = %s
                    ) sub
                    GROUP BY camera_id, camera_name, DATE_TRUNC('second', detected_at)
                    ORDER BY summarized_at DESC
                    LIMIT %s
                """, (camera_name, limit))
            else:
                cur.execute("""
                    SELECT
                        camera_id,
                        camera_name,
                        COUNT(*)                                        AS total_objects,
                        jsonb_object_agg(class_name, class_cnt)         AS class_counts,
                        BOOL_OR(class_name LIKE '%%accident%%')         AS has_accident,
                        ROUND(AVG(inference_ms)::NUMERIC, 1)            AS inference_ms,
                        DATE_TRUNC('second', detected_at)               AS summarized_at
                    FROM (
                        SELECT *,
                            COUNT(*) OVER (
                                PARTITION BY camera_id, class_name,
                                DATE_TRUNC('second', detected_at)
                            ) AS class_cnt
                        FROM detections
                    ) sub
                    GROUP BY camera_id, camera_name, DATE_TRUNC('second', detected_at)
                    ORDER BY summarized_at DESC
                    LIMIT %s
                """, (limit,))
            rows = cur.fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        put_conn(conn)


@app.route("/db/cameras")
def db_cameras():
    """ดึงรายการกล้องพร้อมสถิติ แทน VIEW camera_stats"""
    conn = get_conn()
    if not conn:
        return jsonify({"error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT
                    c.id, c.name, c.stream_url, c.lat, c.lng,
                    c.location, c.is_active,
                    COUNT(DISTINCT d.id)                    AS total_frames_analyzed,
                    COUNT(DISTINCT a.id)                    AS total_accidents,
                    MAX(d.detected_at)                      AS last_detection,
                    ROUND(AVG(d.inference_ms)::NUMERIC, 1)  AS avg_inference_ms
                FROM cameras c
                LEFT JOIN detections d ON d.camera_id = c.id
                LEFT JOIN accidents  a ON a.camera_id  = c.id
                GROUP BY c.id, c.name, c.stream_url, c.lat, c.lng, c.location, c.is_active
                ORDER BY total_accidents DESC
            """)
            rows = cur.fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        put_conn(conn)


@app.route("/db/accident_summary")
def db_accident_summary():
    """สรุปอุบัติเหตุตาม class และกล้อง แทน VIEW accident_summary"""
    conn = get_conn()
    if not conn:
        return jsonify({"error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT
                    accident_type,
                    COUNT(*)                           AS total,
                    COUNT(DISTINCT camera_id)          AS cameras_affected,
                    ROUND(AVG(confidence)::NUMERIC, 3) AS avg_confidence,
                    MAX(occurred_at)                   AS last_occurred
                FROM accidents
                GROUP BY accident_type
                ORDER BY total DESC
            """)
            rows = cur.fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        put_conn(conn)


@app.route("/db/snapshot/<int:accident_id>")
def db_snapshot(accident_id):
    """ดึงภาพ snapshot ของอุบัติเหตุ"""
    conn = get_conn()
    if not conn:
        return jsonify({"error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT snapshot_base64 FROM accidents WHERE id = %s", (accident_id,))
            row = cur.fetchone()
        if row and row["snapshot_base64"]:
            return jsonify({"image": f"data:image/jpeg;base64,{row['snapshot_base64']}"})
        return jsonify({"error": "ไม่พบภาพ"}), 404
    finally:
        put_conn(conn)


@app.route("/db/heatmap")
def db_heatmap():
    """ดึงข้อมูลอุบัติเหตุสำหรับ Heatmap (lat, lng, weight, timestamp)"""
    conn = get_conn()
    if not conn:
        return jsonify({"success": False, "error": "DB ไม่พร้อม"}), 500
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT
                    a.id,
                    a.camera_id,
                    a.occurred_at   AS timestamp,
                    c.lat,
                    c.lng,
                    1               AS weight
                FROM accidents a
                JOIN cameras c ON c.id = a.camera_id
                WHERE c.lat IS NOT NULL AND c.lng IS NOT NULL
                  AND c.lat <> 0 AND c.lng <> 0
                ORDER BY a.occurred_at DESC
            """)
            rows = cur.fetchall()
        data = [
            {
                "id":        r["id"],
                "camera_id": r["camera_id"],
                "timestamp": str(r["timestamp"]),
                "lat":       float(r["lat"]),
                "lon":       float(r["lng"]),
                "weight":    r["weight"]
            }
            for r in rows
        ]
        return jsonify({"success": True, "count": len(data), "data": data})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500
    finally:
        put_conn(conn)


if __name__ == "__main__":
    print("🚀 YOLO Server + PostgreSQL: http://localhost:5001")
    app.run(host="0.0.0.0", port=5001, debug=False, threaded=True)


