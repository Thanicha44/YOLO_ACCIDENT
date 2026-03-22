from yolo_model import model

def run_yolo(frame, conf=0.35):

    results = model(frame, conf=conf)[0]

    detections = []

    for box in results.boxes:
        detections.append({
            "class": model.names[int(box.cls)],
            "confidence": float(box.conf)
        })

    return detections