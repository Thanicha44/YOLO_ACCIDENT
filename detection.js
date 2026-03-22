/**
 * detection.js - YOLOv11n Detection
 * Panel ลอยขวามือ พร้อม stats, log, ภาพผลลัพธ์
 * ใช้ best.pt ผ่าน yolo_server.py
 *
 * การแก้ไข: checkAccident() ส่ง camId + location ไปกับ CustomEvent 'accident'
 * เพื่อให้ accident.js แสดง popup พร้อมชื่อกล้องและตำแหน่ง
 */

const YOLO_SERVER = "http://localhost:5001";

let detectionActive   = false;
let detectionInterval = null;
let currentIntervalMs = 1000;
let currentStreamUrl  = "";
let currentCameraName = "";   // ชื่อเต็ม เช่น "SC-014 TVA-60 จุดกลับรถเขาตาโล"
let totalDetections   = 0;
let frameCount        = 0;
let panelVisible      = true;

const CLASS_COLORS = [
  "#FF4136","#2ECC40","#0074D9","#FF851B","#B10DC9",
  "#FFDC00","#01FF70","#7FDBFF","#F012BE","#3D9970",
  "#FF6B6B","#AAAAAA","#85144b","#39CCCC","#001f3f"
];
const getColor = id => CLASS_COLORS[id % CLASS_COLORS.length];

/* ─── helper: แยกรหัสกล้องและชื่อสถานที่ ─────────────────────
   ชื่อกล้องรูปแบบ: "SC-014 TVA-60 จุดกลับรถเขาตาโล"
   → camId    = "SC-014"
   → location = ส่วนหลังรหัสกล้อง (ตัด code อุปกรณ์ออก)
──────────────────────────────────────────────────────────── */
function parseCameraName(fullName) {
  if (!fullName) return { camId: '', location: '' };

  // จับรหัสกล้อง เช่น SC-014, RC-619, NC-351, CC-002
  const codeMatch = fullName.match(/^([A-Z]{2}-\d{3})/);
  const camId     = codeMatch ? codeMatch[1] : '';

  // ตัด code อุปกรณ์ออก (TVA-xx, TVN-xxx, ATC-x ฯลฯ) เหลือแค่ชื่อสถานที่
  // ตัวอย่าง: "SC-014 TVA-60 จุดกลับรถเขาตาโล" → "จุดกลับรถเขาตาโล"
  const location = fullName
    .replace(/^[A-Z]{2}-\d{3}\s*/,  '')    // ตัด SC-014
    .replace(/^[A-Z]+-\d+\s*/,      '')    // ตัด TVA-60
    .trim();

  return { camId, location };
}

// รับ URL + ชื่อกล้องจาก script.js
window.onStreamChanged = function(newUrl, cameraName) {
  if (!newUrl || newUrl === currentStreamUrl) return;
  if (currentStreamUrl) {
    fetch(`${YOLO_SERVER}/close_stream`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: currentStreamUrl })
    }).catch(() => {});
  }
  currentStreamUrl  = newUrl;
  currentCameraName = cameraName || "";
  if (detectionActive) setTimeout(detectionLoop, 300);
};

async function runDetectionByUrl(url, cameraName) {
  try {
    const res = await fetch(`${YOLO_SERVER}/detect_url`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, conf: 0.35, camera_name: cameraName })
    });
    return await res.json();
  } catch { return null; }
}

// วาด bbox บนจอ CCTV
function drawDetections(detections, frameW, frameH) {
  const video  = document.getElementById("videoPlayer");
  const canvas = document.getElementById("overlay");
  if (!canvas || !video) return;
  const rect = video.getBoundingClientRect();
  canvas.width  = rect.width  || video.clientWidth  || 640;
  canvas.height = rect.height || video.clientHeight || 480;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const scaleX = canvas.width  / (frameW || canvas.width);
  const scaleY = canvas.height / (frameH || canvas.height);
  detections.forEach(det => {
    const { x1, y1, x2, y2 } = det.bbox;
    const color = getColor(det.class_id);
    const sx1 = x1*scaleX, sy1 = y1*scaleY;
    const sw = (x2-x1)*scaleX, sh = (y2-y1)*scaleY;
    ctx.strokeStyle = color; ctx.lineWidth = 2.5;
    ctx.strokeRect(sx1, sy1, sw, sh);
    const label = `${det.class_name} ${(det.confidence*100).toFixed(0)}%`;
    ctx.font = "bold 13px Arial,sans-serif";
    const tw = ctx.measureText(label).width;
    ctx.globalAlpha = 0.85; ctx.fillStyle = color;
    ctx.fillRect(sx1, sy1-20, tw+8, 20);
    ctx.globalAlpha = 1; ctx.fillStyle = "#fff";
    ctx.fillText(label, sx1+4, sy1-5);
  });
}

// อัพเดต panel
function updatePanel(result) {
  frameCount++;
  totalDetections += result.count;
  const g = id => document.getElementById(id);

  const badge = g("yd-top-badge");
  if (badge) {
    badge.textContent = `ทำงาน | ${result.inference_ms}ms`;
    badge.style.background = result.has_accident ? "#dc2626" : "#16a34a";
  }

  if (g("yd-count"))  g("yd-count").textContent  = result.count;
  if (g("yd-ms"))     g("yd-ms").textContent      = result.inference_ms + " ms";
  if (g("yd-total"))  g("yd-total").textContent   = totalDetections;
  if (g("yd-frames")) g("yd-frames").textContent  = frameCount;

  const listEl = g("yd-class-list");
  if (listEl) {
    listEl.innerHTML = "";
    Object.entries(result.class_counts || {}).forEach(([cls, cnt], i) => {
      const li = document.createElement("li");
      li.innerHTML = `<span class="yd-dot" style="background:${getColor(i)}"></span>
        <span>${cls}</span><span class="yd-cnt">${cnt}</span>`;
      listEl.appendChild(li);
    });
  }

  const logEl = g("yd-log");
  if (logEl && result.count > 0) {
    const t = new Date().toLocaleTimeString("th-TH");
    const summary = Object.entries(result.class_counts||{}).map(([k,v])=>`${k}(${v})`).join(", ");
    const row = document.createElement("div");
    row.className = result.has_accident ? "yd-log-row yd-log-accident" : "yd-log-row";
    row.innerHTML = `<span class="yd-log-t">${t}</span> พบ ${result.count}: ${summary}
      <span class="yd-log-ms">${result.inference_ms}ms</span>`;
    logEl.prepend(row);
    while (logEl.children.length > 50) logEl.removeChild(logEl.lastChild);
  }

  const img = g("yd-img");
  if (img && result.annotated_image) img.src = result.annotated_image;
}

function setStatus(text, color) {
  const el = document.getElementById("statusBadge");
  if (!el) return;
  el.textContent = text;
  el.style.cssText = `background:${color};color:#fff;padding:3px 10px;
    border-radius:12px;font-size:12px;font-weight:bold;`;
}

/* ─────────────────────────────────────────────────────────────
   checkAccident — ตรวจสอบและยิง CustomEvent 'accident'
   พร้อมส่ง: cam (ชื่อเต็ม), camId (รหัส), location (สถานที่)
───────────────────────────────────────────────────────────── */
let _lastAccidentActive = false;

function checkAccident(classCounts, result) {
  const foundClasses = Object.keys(classCounts).filter(c =>
    c.toLowerCase().includes("accident")
  );
  const hasAccident = foundClasses.length > 0 || result?.has_accident;

  if (hasAccident && !_lastAccidentActive) {
    _lastAccidentActive = true;

    /* แยก camId + location จากชื่อกล้อง */
    const { camId, location } = parseCameraName(currentCameraName);

    /* confidence: หาค่าสูงสุดจาก detections */
    let score = 0;
    if (result?.detections) {
      result.detections
        .filter(d => (d.class_name || '').toLowerCase().includes('accident'))
        .forEach(d => { if (d.confidence > score) score = d.confidence; });
    }

    /* ยิง CustomEvent ไปให้ accident.js */
    window.dispatchEvent(new CustomEvent('accident', {
      detail: {
        cam:      currentCameraName,   // ชื่อเต็ม เช่น "SC-014 TVA-60 จุดกลับรถเขาตาโล"
        camId,                         // รหัส เช่น "SC-014"
        location,                      // สถานที่ เช่น "จุดกลับรถเขาตาโล"
        score,                         // confidence (0–1)
        classes:  foundClasses,
      }
    }));

  } else if (!hasAccident && _lastAccidentActive) {
    _lastAccidentActive = false;
    window.dispatchEvent(new Event('accident:clear'));
  }
}

async function detectionLoop() {
  if (!detectionActive || !currentStreamUrl) return;
  if (currentStreamUrl.startsWith("blob:")) return;
  const result = await runDetectionByUrl(currentStreamUrl, currentCameraName);
  if (!result) { setStatus("Server ออฟไลน์", "#dc2626"); return; }
  if (!result.success) { setStatus("ดึง stream ไม่ได้", "#f97316"); return; }
  updatePanel(result);
  if (result.has_accident) {
    setStatus(`⚠️ ACCIDENT! | ${result.inference_ms}ms`, "#dc2626");
  } else if (result.count > 0) {
    setStatus(`🎯 ${result.count} วัตถุ | ${result.inference_ms}ms`, "#16a34a");
  } else {
    setStatus(`ไม่พบวัตถุ | ${result.inference_ms}ms`, "#4b5563");
  }
  /* ส่ง result ด้วยเพื่อดึง confidence */
  checkAccident(result.class_counts || {}, result);
}

function toggleDetection() {
  detectionActive = !detectionActive;
  const btn   = document.getElementById("detectionBtn");
  const panel = document.getElementById("yd-float-panel");

  if (detectionActive) {
    totalDetections = 0; frameCount = 0; _lastAccidentActive = false;
    if (panel) panel.style.display = "flex";
    detectionLoop();
    detectionInterval = setInterval(detectionLoop, currentIntervalMs);
    if (btn) { btn.textContent = "⏹ หยุด Detection"; btn.style.background = "#16a34a"; }
    setStatus("กำลังทำงาน...", "#1d4ed8");
  } else {
    clearInterval(detectionInterval);
    _lastAccidentActive = false;
    if (panel) panel.style.display = "none";
    const canvas = document.getElementById("overlay");
    if (canvas) canvas.getContext("2d").clearRect(0,0,canvas.width,canvas.height);
    if (btn) { btn.textContent = "Detection"; btn.style.background = ""; }
    setStatus("", "transparent");
  }
}

// สร้าง panel ลอยขวามือ
function injectPanel() {
  if (document.getElementById("yd-float-panel")) return;

  const panel = document.createElement("div");
  panel.id = "yd-float-panel";
  panel.innerHTML = `
    <div class="yd-float-header">
      <div class="yd-float-title">
        <span class="yd-pulse"></span>
        <span>YOLOv11n Detection</span>
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        <span id="yd-top-badge" class="yd-top-badge">รอ...</span>
        <button class="yd-collapse-btn" id="yd-collapse-btn" title="ย่อ/ขยาย">▼</button>
      </div>
    </div>

    <div id="yd-float-body">
      <div id="yd-model-info" class="yd-model-info">กำลังเชื่อมต่อ...</div>

      <div class="yd-panel-controls">
        <button class="yd-ctrl-btn" id="yd-stop-btn">■ หยุด Detection</button>
        <label class="yd-conf-label">Confidence:
          <input type="range" id="yd-conf-slider" min="10" max="90" value="35" class="yd-slider" />
          <span id="yd-conf-val">0.35</span>
        </label>
        <label class="yd-conf-label">ทุก:
          <select id="intervalSelect" class="yd-select">
            <option value="200">0.2s</option>
            <option value="500">0.5s</option>
            <option value="1000" selected>1s</option>
            <option value="2000">2s</option>
          </select>
        </label>
      </div>

      <div class="yd-stats">
        <div class="yd-stat"><div id="yd-count">0</div><div>วัตถุในเฟรม</div></div>
        <div class="yd-stat yd-stat-ms"><div id="yd-ms">-</div><div>เวลา inference</div></div>
        <div class="yd-stat"><div id="yd-total">0</div><div>รวมที่พบ</div></div>
        <div class="yd-stat"><div id="yd-frames">0</div><div>เฟรมที่วิเคราะห์</div></div>
      </div>

      <div class="yd-section-title">วัตถุในเฟรมปัจจุบัน</div>
      <ul id="yd-class-list" class="yd-class-list"></ul>

      <div class="yd-section-title">Log การตรวจจับ</div>
      <div id="yd-log" class="yd-log"></div>

      <div class="yd-section-title">ภาพผลลัพธ์ (จาก server)</div>
      <img id="yd-img" class="yd-img" src="" alt="ผลลัพธ์" />
    </div>
  `;

  document.body.appendChild(panel);

  document.getElementById("yd-collapse-btn").onclick = () => {
    panelVisible = !panelVisible;
    const body = document.getElementById("yd-float-body");
    const btn  = document.getElementById("yd-collapse-btn");
    body.style.display = panelVisible ? "block" : "none";
    btn.textContent    = panelVisible ? "▼" : "▲";
  };

  document.getElementById("yd-stop-btn").onclick = toggleDetection;

  const slider = document.getElementById("yd-conf-slider");
  slider?.addEventListener("input", () => {
    document.getElementById("yd-conf-val").textContent = (slider.value/100).toFixed(2);
  });
}

function injectStyles() {
  if (document.getElementById("yd-styles")) return;
  const s = document.createElement("style");
  s.id = "yd-styles";
  s.textContent = `
    #yd-float-panel {
      display: none;
      flex-direction: column;
      position: fixed;
      top: 90px;
      right: 10px;
      width: 480px;
      max-height: calc(100vh - 100px);
      background: rgba(8,8,24,0.97);
      border: 1px solid #e94560;
      border-radius: 10px;
      z-index: 9999;
      font-family: 'Sarabun', Arial, sans-serif;
      font-size: 15px;
      color: #eee;
      box-shadow: 0 4px 24px rgba(233,69,96,0.3);
      overflow: hidden;
    }
    .yd-float-header {
      display: flex; align-items: center; justify-content: space-between;
      background: linear-gradient(90deg,#1a0a1a,#2a0a2a);
      padding: 12px 14px;
      border-bottom: 1px solid #e94560;
      cursor: move;
    }
    .yd-float-title { display:flex; align-items:center; gap:8px; font-weight:bold; font-size:16px; color:#e94560; }
    .yd-pulse {
      width:12px; height:12px; border-radius:50%; background:#e94560;
      animation: yd-blink 1.2s infinite;
    }
    @keyframes yd-blink { 0%,100%{opacity:1} 50%{opacity:0.2} }
    .yd-top-badge {
      background:#1e3a5f; color:#60c8ff;
      padding:3px 10px; border-radius:12px; font-size:12px; font-weight:bold;
      transition: background 0.3s;
    }
    .yd-collapse-btn {
      background:none; border:none; color:#e94560; cursor:pointer;
      font-size:16px; padding:0 4px; line-height:1;
    }
    #yd-float-body { overflow-y:auto; max-height:calc(100vh - 160px); padding:12px 14px; }
    .yd-model-info { background:#1e3a5f; border-radius:6px; padding:7px 10px; font-size:12px; color:#93c5fd; margin-bottom:10px; }
    .yd-panel-controls { display:flex; flex-direction:column; gap:7px; margin-bottom:10px; }
    .yd-ctrl-btn {
      background:#7f1d1d; border:1px solid #dc2626; color:#fff;
      padding:8px 12px; border-radius:6px; cursor:pointer; font-size:14px; font-weight:bold;
    }
    .yd-ctrl-btn:hover { background:#dc2626; }
    .yd-conf-label { display:flex; align-items:center; gap:8px; font-size:13px; color:#aaa; }
    .yd-slider { flex:1; accent-color:#e94560; }
    .yd-select { background:#1a1a3a; border:1px solid #333; color:#fff; border-radius:4px; padding:3px 6px; font-size:13px; }
    .yd-stats { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin-bottom:10px; }
    .yd-stat { background:#1a1a3a; border-radius:6px; padding:8px 5px; text-align:center; }
    .yd-stat > div:first-child { font-size:20px; font-weight:bold; color:#60c8ff; }
    .yd-stat > div:last-child  { font-size:11px; color:#aaa; margin-top:2px; }
    .yd-stat-ms > div:first-child { font-size:15px !important; }
    .yd-section-title { color:#e94560; font-weight:bold; font-size:12px; margin:7px 0 4px; }
    .yd-class-list { list-style:none; padding:0; margin:0 0 6px; }
    .yd-class-list li { display:flex; align-items:center; gap:6px; padding:5px 7px; background:#1a1a3a; border-radius:4px; margin-bottom:3px; font-size:13px; }
    .yd-dot { width:10px; height:10px; border-radius:50%; flex-shrink:0; }
    .yd-cnt { margin-left:auto; background:#e94560; border-radius:10px; padding:1px 8px; color:#fff; font-size:12px; }
    .yd-log { background:#080812; border-radius:5px; padding:6px; max-height:160px; overflow-y:auto; margin-bottom:6px; font-size:12px; }
    .yd-log-row { padding:3px 0; border-bottom:1px solid #1a1a3a; color:#ccc; }
    .yd-log-accident { color:#fca5a5 !important; }
    .yd-log-t   { color:#60c8ff; margin-right:3px; }
    .yd-log-ms  { color:#4ade80; float:right; }
    .yd-img { width:100%; border-radius:6px; border:1px solid #333; background:#080812; }
    .yd-img[src=""] { display:none; }
  `;
  document.head.appendChild(s);
}

function makeDraggable(el) {
  const header = el.querySelector(".yd-float-header");
  if (!header) return;
  let ox=0, oy=0, mx=0, my=0;
  header.onmousedown = e => {
    e.preventDefault();
    ox = el.offsetLeft; oy = el.offsetTop;
    mx = e.clientX;     my = e.clientY;
    document.onmousemove = e2 => {
      el.style.left = (ox + e2.clientX - mx) + "px";
      el.style.top  = (oy + e2.clientY - my) + "px";
      el.style.right = "auto";
    };
    document.onmouseup = () => { document.onmousemove = null; document.onmouseup = null; };
  };
}

async function checkServerStatus() {
  try {
    const res  = await fetch(`${YOLO_SERVER}/status`);
    const data = await res.json();
    const db   = data.db_connected ? "🗄️DB✅" : "🗄️DB❌";
    if (!detectionActive) setStatus(`YOLOv11n พร้อม | ${data.num_classes} classes | ${db}`, "#16a34a");
    const info  = document.getElementById("yd-model-info");
    const badge = document.getElementById("yd-top-badge");
    if (info)  info.innerHTML = `<b>Model:</b> YOLOv11n | <b>Classes:</b> ${Object.values(data.classes).join(", ")}`;
    if (badge && !detectionActive) badge.textContent = `พร้อม | ${data.num_classes} classes`;
    return true;
  } catch {
    if (!detectionActive) setStatus("YOLOv11n ออฟไลน์", "#dc2626");
    const badge = document.getElementById("yd-top-badge");
    if (badge) { badge.textContent = "ออฟไลน์"; badge.style.background = "#7f1d1d"; }
    return false;
  }
}

function bindElements() {
  const detBtn = document.getElementById("detectionBtn");
  if (detBtn) detBtn.onclick = toggleDetection;

  document.addEventListener("change", e => {
    if (e.target.id === "intervalSelect") {
      currentIntervalMs = parseInt(e.target.value) || 1000;
      if (detectionActive) {
        clearInterval(detectionInterval);
        detectionInterval = setInterval(detectionLoop, currentIntervalMs);
      }
    }
  });
}

function init() {
  injectStyles();
  injectPanel();
  makeDraggable(document.getElementById("yd-float-panel"));
  bindElements();
  checkServerStatus();
  setInterval(checkServerStatus, 30000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else { init(); }