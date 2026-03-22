from flask import Blueprint, request, jsonify
from stream import get_frame_from_url
from detector import run_yolo

detect_bp = Blueprint("detect", __name__)

@detect_bp.route("/detect_url", methods=["POST"])
def detect_url():

    data = request.get_json()

    url = data.get("url")

    frame = get_frame_from_url(url)

    if frame is None:
        return jsonify({"error":"stream error"})

    detections = run_yolo(frame)

    return jsonify({
        "success": True,
        "detections": detections
    })