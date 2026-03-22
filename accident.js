// accident.js — แจ้งเตือนอุบัติเหตุพร้อมชื่อกล้อง + ตำแหน่ง
(() => {
  'use strict';

  /* ─── State machine ─────────────────────────────────────── */
  const TH   = 0.55;   // confidence threshold
  const HIT  = 3;      // ต้องเห็นต่อเนื่องกี่ครั้งจึงถือว่า "มีเหตุ"
  const MISS = 6;      // ไม่เห็นกี่ครั้งจึงถือว่า "ยุติ"

  const S = { on: 0, off: 0, active: false };

  function update(accBoxes) {
    const has = (accBoxes || []).some(
      b => (b.class || '').toLowerCase() === 'accident' && b.score >= TH
    );
    if (has) {
      S.on++; S.off = 0;
      if (!S.active && S.on >= HIT) { S.active = true; fire('start'); }
    } else {
      S.on = 0; S.off++;
      if (S.active && S.off >= MISS) { S.active = false; fire('end'); }
    }
    return S.active;
  }

  const L = { start: [], end: [] };
  function on(evt, cb) { (L[evt] || []).push(cb); }
  function fire(evt)   { (L[evt] || []).forEach(fn => { try { fn(); } catch {} }); }

  window.accident = { update, on, get active() { return S.active; } };
})();


// ─── UI: Popup แจ้งเตือน + เสียง + Notification ─────────────
(() => {
  'use strict';

  /* ── DOM refs ── */
  const bannerEl  = document.getElementById('alertBanner');
  const videoWrap = document.querySelector('#videoPreview .video-wrap')
                 || document.getElementById('videoPreview');
  const vEl       = document.getElementById('videoPlayer');
  const cEl       = document.getElementById('overlay');

  /* ── Config ── */
  const COOLDOWN_MS   = 20_000;
  const BANNER_TTL_MS = 15_000;
  const TOAST_TTL_MS  = 8_000;

  let audioCtx      = null;
  let flashTimer    = null;
  let hideTimer     = null;
  let cooldownUntil = 0;

  /* ═══════════════════════════════════════════
     INJECT STYLES (popup + toast + flash)
  ═══════════════════════════════════════════ */
  (function injectStyles() {
    if (document.getElementById('acc-notify-styles')) return;
    const s = document.createElement('style');
    s.id = 'acc-notify-styles';
    s.textContent = `
      /* ── Toast Stack (top-right) ─────────────── */
      #acc-toast-stack {
        position: fixed;
        top: 80px;
        right: 18px;
        z-index: 99999;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
      }

      .acc-toast {
        pointer-events: all;
        min-width: 320px;
        max-width: 400px;
        background: linear-gradient(135deg, #0d0d1a 0%, #1a0a0a 100%);
        border: 1px solid #dc2626;
        border-left: 4px solid #dc2626;
        border-radius: 10px;
        padding: 0;
        box-shadow: 0 8px 32px rgba(220,38,38,0.45), 0 2px 8px rgba(0,0,0,0.6);
        overflow: hidden;
        animation: accToastIn 0.4s cubic-bezier(0.16,1,0.3,1) forwards;
        font-family: 'Sarabun', 'Segoe UI', sans-serif;
      }
      .acc-toast.closing {
        animation: accToastOut 0.35s ease-in forwards;
      }

      @keyframes accToastIn {
        from { opacity: 0; transform: translateX(40px) scale(0.95); }
        to   { opacity: 1; transform: translateX(0)    scale(1);    }
      }
      @keyframes accToastOut {
        from { opacity: 1; transform: translateX(0)    scale(1);    max-height: 200px; }
        to   { opacity: 0; transform: translateX(40px) scale(0.92); max-height: 0;     }
      }

      /* progress bar on top */
      .acc-toast-progress {
        height: 3px;
        background: #dc2626;
        animation: accProgress linear forwards;
        transform-origin: left;
      }
      @keyframes accProgress {
        from { transform: scaleX(1);  }
        to   { transform: scaleX(0); }
      }

      .acc-toast-inner {
        padding: 12px 14px 12px 12px;
        display: flex;
        gap: 10px;
        align-items: flex-start;
      }

      /* icon pulsing */
      .acc-toast-icon {
        font-size: 26px;
        line-height: 1;
        animation: accIconPulse 0.8s ease infinite alternate;
        flex-shrink: 0;
        margin-top: 2px;
      }
      @keyframes accIconPulse {
        from { transform: scale(1);    filter: drop-shadow(0 0 4px #dc2626); }
        to   { transform: scale(1.18); filter: drop-shadow(0 0 10px #ff0000); }
      }

      .acc-toast-body { flex: 1; min-width: 0; }

      .acc-toast-title {
        font-size: 13px;
        font-weight: 700;
        color: #ff6b6b;
        letter-spacing: 1.4px;
        text-transform: uppercase;
        margin-bottom: 4px;
      }

      .acc-toast-cam {
        font-size: 15px;
        font-weight: 700;
        color: #fff;
        margin-bottom: 3px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .acc-toast-loc {
        font-size: 12px;
        color: #f87171;
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .acc-toast-loc svg { flex-shrink: 0; }

      .acc-toast-meta {
        margin-top: 7px;
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }
      .acc-toast-chip {
        font-size: 10px;
        padding: 2px 8px;
        border-radius: 20px;
        font-weight: 700;
        letter-spacing: 0.8px;
      }
      .chip-conf  { background: rgba(220,38,38,0.25); color: #fca5a5; border: 1px solid #dc2626; }
      .chip-time  { background: rgba(255,255,255,0.06); color: #9ca3af; border: 1px solid #374151; }
      .chip-cam   { background: rgba(59,130,246,0.2); color: #93c5fd; border: 1px solid #3b82f6; }

      .acc-toast-close {
        background: none;
        border: none;
        color: #6b7280;
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
        padding: 0;
        flex-shrink: 0;
        transition: color 0.2s;
      }
      .acc-toast-close:hover { color: #fff; }

      /* ── Banner บน video ─────────────────────── */
      #alertBanner {
        position: absolute;
        bottom: 0; left: 0; right: 0;
        background: linear-gradient(90deg, rgba(180,0,0,0.95), rgba(220,38,38,0.90));
        color: #fff;
        font-size: 13px;
        font-weight: 700;
        font-family: 'Sarabun', sans-serif;
        padding: 8px 12px;
        text-align: center;
        letter-spacing: 0.5px;
        z-index: 100;
        transition: opacity 0.3s;
      }
      #alertBanner.hidden { display: none !important; }
      #alertBanner.show   { display: block; }

      /* ── Flash border รอบวิดีโอ ──────────────── */
      .alerting {
        box-shadow: 0 0 0 3px #dc2626 !important;
        transition: box-shadow 0.15s;
      }
      .alerting-2 {
        box-shadow: 0 0 0 6px rgba(220,38,38,0.5) !important;
      }
    `;
    document.head.appendChild(s);
  })();

  /* ── Toast stack container ── */
  function getStack() {
    let el = document.getElementById('acc-toast-stack');
    if (!el) { el = document.createElement('div'); el.id = 'acc-toast-stack'; document.body.appendChild(el); }
    return el;
  }

  /* ═══════════════════════════════════════════
     showToast — popup แจ้งเตือนหลัก
  ═══════════════════════════════════════════ */
  function showToast({ camName = '', location = '', confidence = 0, camId = '' }) {
    const stack = getStack();
    const pct   = confidence > 0 ? Math.round(confidence * 100) : null;
    const now   = new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    /* สร้าง element */
    const toast = document.createElement('div');
    toast.className = 'acc-toast';

    toast.innerHTML = `
      <div class="acc-toast-progress" style="animation-duration:${TOAST_TTL_MS}ms"></div>
      <div class="acc-toast-inner">
        <div class="acc-toast-icon">🚨</div>
        <div class="acc-toast-body">
          <div class="acc-toast-title">⚠ Accident Detected</div>
          <div class="acc-toast-cam">${camName || 'กล้องไม่ระบุ'}</div>
          ${location ? `
          <div class="acc-toast-loc">
            <svg width="11" height="14" viewBox="0 0 11 14" fill="none">
              <path d="M5.5 0C2.46 0 0 2.46 0 5.5c0 3.85 5.5 8.5 5.5 8.5S11 9.35 11 5.5C11 2.46 8.54 0 5.5 0zm0 7.5a2 2 0 110-4 2 2 0 010 4z" fill="#f87171"/>
            </svg>
            ${location}
          </div>` : ''}
          <div class="acc-toast-meta">
            ${pct !== null ? `<span class="acc-toast-chip chip-conf">AI ${pct}%</span>` : ''}
            ${camId ? `<span class="acc-toast-chip chip-cam">${camId}</span>` : ''}
            <span class="acc-toast-chip chip-time">${now}</span>
          </div>
        </div>
        <button class="acc-toast-close" title="ปิด">✕</button>
      </div>
    `;

    /* ปุ่มปิด */
    toast.querySelector('.acc-toast-close').onclick = () => closeToast(toast);

    stack.prepend(toast);

    /* ปิดอัตโนมัติ */
    const timer = setTimeout(() => closeToast(toast), TOAST_TTL_MS);
    toast._closeTimer = timer;

    /* จำกัดจำนวน toast */
    const toasts = stack.querySelectorAll('.acc-toast');
    if (toasts.length > 5) closeToast(toasts[toasts.length - 1]);
  }

  function closeToast(toast) {
    if (!toast || toast._closing) return;
    toast._closing = true;
    clearTimeout(toast._closeTimer);
    toast.classList.add('closing');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  }

  /* ── Banner บน video ── */
  function showBanner(msg) {
    if (!bannerEl) return;
    bannerEl.textContent = msg;
    bannerEl.classList.remove('hidden');
    bannerEl.classList.add('show');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideBanner, BANNER_TTL_MS);
  }
  function hideBanner() {
    if (!bannerEl) return;
    bannerEl.classList.remove('show');
    bannerEl.classList.add('hidden');
  }

  /* ── Flash border ── */
  function flashOn() {
    videoWrap?.classList.add('alerting');
    clearInterval(flashTimer);
    flashTimer = setInterval(() => videoWrap?.classList.toggle('alerting-2'), 350);
  }
  function flashOff() {
    clearInterval(flashTimer);
    videoWrap?.classList.remove('alerting', 'alerting-2');
  }

  /* ── เสียงเตือน ── */
  function playBeep(times = 6, freq = 1000, dur = 0.15, gap = 0.12) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      let t = audioCtx.currentTime;
      for (let i = 0; i < times; i++) {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        o.connect(g); g.connect(audioCtx.destination);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
        o.start(t); o.stop(t + dur);
        t += dur + gap;
      }
    } catch {}
  }

  /* ── Notification API ── */
  function notifyDesktop(title, body, imageDataUrl) {
    if (!('Notification' in window)) return;
    const send = () => {
      try { new Notification(title, { body, image: imageDataUrl || undefined }); } catch {}
    };
    if (Notification.permission === 'granted') send();
    else if (Notification.permission !== 'denied') {
      Notification.requestPermission().then(p => p === 'granted' && send());
    }
  }

  /* ── Snap frame ── */
  function snapFrame() {
    if (!vEl?.videoWidth) return null;
    const can = document.createElement('canvas');
    can.width = vEl.videoWidth; can.height = vEl.videoHeight;
    const ctx = can.getContext('2d');
    ctx.drawImage(vEl, 0, 0);
    try { ctx.drawImage(cEl, 0, 0, can.width, can.height); } catch {}
    return can.toDataURL('image/jpeg', 0.9);
  }

  /* ── Download snapshot ── */
  function download(dataUrl, filename = 'accident.jpg') {
    const a = document.createElement('a');
    a.href = dataUrl; a.download = filename; a.click();
  }

  /* ═══════════════════════════════════════════
     Event Listeners
  ═══════════════════════════════════════════ */

  /* รับ event 'accident' จาก detection.js ที่ส่งข้อมูลกล้องมา */
  window.addEventListener('accident', (e) => {
    const now = Date.now();
    if (now < cooldownUntil) return;
    cooldownUntil = now + COOLDOWN_MS;

    const {
      score      = 0,
      cam        = '',       // ชื่อเต็มกล้อง เช่น "SC-014 TVA-60 จุดกลับรถเขาตาโล"
      camId      = '',       // รหัสกล้อง เช่น "SC-014"
      location   = '',       // ข้อความสถานที่ เช่น "จุดกลับรถเขาตาโล"
    } = e.detail || {};

    /* Banner บน video */
    const pct = score > 0 ? Math.round(score * 100) : '';
    const bannerText = `🚨 พบอุบัติเหตุ${cam ? ' — ' + cam : ''}${pct ? '  (' + pct + '%)' : ''}`;
    showBanner(bannerText);

    /* Toast popup */
    showToast({ camName: cam, location, confidence: score, camId });

    /* เอฟเฟกต์ */
    flashOn();
    playBeep();

    /* Desktop notification */
    const shot = snapFrame();
    notifyDesktop('🚨 พบอุบัติเหตุ!', `${cam || ''}${pct ? ' • ' + pct + '%' : ''}`, shot);

    /* บันทึกภาพ (ปิดได้) */
    if (shot) download(shot, `accident_${Date.now()}.jpg`);
  });

  window.addEventListener('accident:clear', () => {
    flashOff();
    hideBanner();
    playBeep(1, 600, 0.08, 0);
  });

})();