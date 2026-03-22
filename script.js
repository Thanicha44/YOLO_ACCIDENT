// script.js (fixed)
// - ใช้ Esri/OSM เป็นค่าเริ่มต้น (ไม่พึ่ง Google tile)
// - HLS เสถียรขึ้น, อัปเดตลิงก์ Open RAW อัตโนมัติ

(() => {
  'use strict';

  const bootstrapCams = [
    {name: "SC-014 TVA-60 จุดกลับรถเขาตาโล", url: "https://stream2.ioc.pattaya.go.th/live/SC-014.m3u8?hls_ctx=aq1o4098", lat: 12.91006, lng: 100.8959148},
    {name: "SC-015 TVA-61 จุดกลับรถเขาตาโล", url: "https://stream2.ioc.pattaya.go.th/live/SC-015.m3u8?hls_ctx=301iuj73", lat: 12.9100652, lng: 100.8959155},
    {name: "SC-016 ATC-1 แยกสุขุมวิท-เขาตาโล", url: "https://stream2.ioc.pattaya.go.th/live/RC-590.m3u8?hls_ctx=3e056imt", lat: 12.910069, lng: 100.895912},
    {name: "RC-419 สี่แยกพัทยาใต้ - สุขุมวิท", url: "https://stream2.ioc.pattaya.go.th/live/RC-419.m3u8?hls_ctx=6he2rs8q", lat: 12.88222, lng: 100.904293},
    {name: "SC-008 TVA-89 แยกเขาตาโลเลียบทางรถไฟ", url: "https://stream2.ioc.pattaya.go.th/live/SC-008.m3u8?hls_ctx=92csjp78", lat: 12.9091033, lng: 100.9012205},
    {name: "RC-619 TVS-42 ปากซอยวัดบุณย์กัญจนาราม", url: "https://stream2.ioc.pattaya.go.th/live/RC-619.m3u8?hls_ctx=o4t9lm36", lat: 12.8895075, lng: 100.8973051},
    {name: "TVA - 088 แยกซอยวัดธรรมเลียบทางรถไฟ", url: "https://stream2.ioc.pattaya.go.th/live/SC-187.m3u8?hls_ctx=l0t14tla", lat: 12.87808, lng: 100.906047},
    {name: "CC-002 TVA-18 จุดกลับรถโชคดีค้าไม้", url: "https://stream1.ioc.pattaya.go.th/live/CC-002.m3u8?hls_ctx=69rkl7s3", lat: 12.946846, lng: 100.905277},
    {name: "NC-351 ATC-14 14-แยกปริญญา", url: "https://stream1.ioc.pattaya.go.th/live/NC-351.m3u8?hls_ctx=u2496253", lat: 12.949934, lng: 100.897356},
    {name: "CC-189 บริเวณ แยกพัทยากลางสาย 2", url: "https://stream1.ioc.pattaya.go.th/live/CC-189.m3u8", lat: 12.936567, lng: 100.886472},
    {name: "SC-168 สามแยกเทพพระยา", url: "https://stream1.ioc.pattaya.go.th/live/CC-189.m3u8?hls_ctx=c278029p", lat: 12.904476, lng: 100.869254},
    {name: "SC-304 แยกหนองพอง", url: "https://stream2.ioc.pattaya.go.th/live/SC-304.m3u8?hls_ctx=10275753", lat: 12.887923, lng: 100.881362},
    {name: "CC-005 ตัวอย่าง 1", url: "01-1.mp4", lat: 12.945355, lng: 100.904448, is_local_video: true},
    {name: "CC-376 ตัวอย่าง 2", url: "02-1.mp4", lat: 12.93393, lng: 100.894518, is_local_video: true},
  ];

  // ---------- State / Refs ----------
  let cameras = [...bootstrapCams];
  window.__cameras = cameras; // ← expose ให้ detection.js รู้จัก

  let current = -1;
  let hls = null;

  const video          = document.getElementById('videoPlayer');
  const locationLabel  = document.getElementById('locationLabel');
  const cameraItemsBox = document.getElementById('cameraItems');

  // ---------- โหลดกล้องจาก cameras.json (แทน bootstrapCams) ----------
  // อ่านไฟล์ cameras.json และอัปเดต cameras array + map + list
  // ถ้าโหลดไม่ได้จะใช้ bootstrapCams แทน
  function loadCamerasFromJSON() {
    fetch('cameras.json?t=' + Date.now())
      .then(res => res.json())
      .then(list => {
        if (!Array.isArray(list) || list.length === 0) return;
        cameras.length = 0;
        list.forEach(c => cameras.push(c));
        window.__cameras = cameras;
        updateMarkers();
        updateList();
        // เล่นกล้องแรกอัตโนมัติ
        if (cameras.length > 0) selectCamera(0);
      })
      .catch(err => {
        console.warn('โหลด cameras.json ไม่ได้ ใช้ bootstrap แทน:', err);
      });
  }

  // ---------- Map ----------
  let map, miniMap, markers = [], currentBasemap;

  const cameraIcon = L.icon({
    iconUrl: "https://i.postimg.cc/6p2dcG1b/image.png",
    iconSize: [32, 32], iconAnchor: [16, 32], popupAnchor: [0, -32]
  });

  function esriImagery() {
    return L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: '&copy; Esri, Maxar, Earthstar Geographics', maxZoom: 19 }
    );
  }
  function esriTopo() {
    return L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      { attribution: '&copy; Esri', maxZoom: 19 }
    );
  }
  function osm() {
    return L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { attribution: '&copy; OpenStreetMap', maxZoom: 19 }
    );
  }
  function cartoDark() {
    return L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      { subdomains: 'abcd', maxZoom: 19, attribution: '&copy; CARTO & OSM' }
    );
  }

  function initMaps() {
    map = L.map('map').setView([12.9276, 100.8766], 12);
    currentBasemap = esriImagery().addTo(map);

    miniMap = L.map('miniMap', { zoomControl: false }).setView([12.95, 100.89], 9);
    osm().addTo(miniMap);

    map.on('move', () => miniMap.setView(map.getCenter(), Math.max(map.getZoom() - 4, 1)));

    updateMarkers();
    updateList();
  }

  function updateMarkers() {
    markers.forEach(m => map.removeLayer(m));
    markers = [];
    cameras.forEach((cam, i) => {
      const m = L.marker([cam.lat, cam.lng], { icon: cameraIcon })
        .addTo(map)
        .bindPopup(`<b>${cam.name}</b><br>${cam.lat.toFixed(6)}, ${cam.lng.toFixed(6)}`);
      m.on('click', () => selectCamera(i));
      markers.push(m);
    });
  }

  function updateList() {
    cameraItemsBox.innerHTML = '';
    cameras.forEach((cam, i) => {
      const el = document.createElement('div');
      el.className = `camera-item ${current === i ? 'active' : ''}`;
      el.innerHTML = `
        <div class="camera-name">${cam.name}</div>
        <div class="camera-coords">${cam.lat.toFixed(6)}, ${cam.lng.toFixed(6)}</div>
        <div class="camera-actions">
          <button class="btn" data-play="${i}">▶ เล่น</button>
          <button class="btn" data-view="${i}">ไปที่จุด</button>
        </div>`;
      cameraItemsBox.appendChild(el);
    });

    cameraItemsBox.querySelectorAll('[data-play]').forEach(b => {
      b.onclick = () => selectCamera(+b.dataset.play);
    });
    cameraItemsBox.querySelectorAll('[data-view]').forEach(b => {
      b.onclick = () => {
        const cam = cameras[+b.dataset.view];
        map.setView([cam.lat, cam.lng], 16);
      };
    });
  }

  // ---------- Video / HLS ----------
  // รองรับ is_local_video: true → เล่น MP4 จากไฟล์ local โดยตรง
  function playVideo(url, isLocalVideo) {
    if (hls) {
      try { hls.destroy(); } catch {}
      hls = null;
    }
    try {
      video.pause();
      video.removeAttribute('src');
    } catch {}

    video.crossOrigin = 'anonymous';
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;

    if (typeof setRawLink === 'function') {
      setRawLink(url);
    }

    // is_local_video หรือ URL ที่ไม่ใช่ .m3u8 → เล่นเป็น MP4 ตรงๆ
    if (isLocalVideo || !url.includes('.m3u8')) {
      video.src = url;
      video.loop = !!isLocalVideo; // วนซ้ำถ้าเป็น local video
      video.load();
      video.play().catch(err => console.warn("ไม่สามารถเล่น MP4 อัตโนมัติได้:", err));
    } else {
      if (window.Hls && Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
          backBufferLength: 60,
          xhrSetup: xhr => { xhr.withCredentials = false; }
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(()=>{ /* autoplay policy */ });
        });
        hls.on(Hls.Events.ERROR, (_, data) => {
          console.warn('HLS error', data);
          if (data?.fatal) {
            switch (data.type) {
              case Hls.ErrorTypes.NETWORK_ERROR: hls.startLoad(); break;
              case Hls.ErrorTypes.MEDIA_ERROR: hls.recoverMediaError(); break;
              default: try { hls.destroy(); } catch {}
            }
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
        video.addEventListener('loadedmetadata', () => video.play().catch(()=>{}), { once: true });
      } else {
        console.warn('HLS not supported in this browser');
      }
    }
  }

  // ---------- Select Camera ----------
  function selectCamera(idx) {
    current = idx;
    const cam = cameras[idx];

    // ← แจ้ง detection.js ว่ากล้องเปลี่ยนแล้ว (ส่งชื่อกล้องไปด้วย)
    if (window.onStreamChanged) window.onStreamChanged(cam.url, cam.name);

    playVideo(cam.url, cam.is_local_video);

    map.setView([cam.lat, cam.lng], 15);
    if (locationLabel) locationLabel.textContent = cam.name;
    updateList();
  }

  // ---------- Search ----------
  const searchInput = document.getElementById('searchInput');
  searchInput?.addEventListener('input', e => {
    const q = (e.target.value || '').toLowerCase();
    [...cameraItemsBox.children].forEach((node, i) => {
      const name = cameras[i].name.toLowerCase();
      node.style.display = name.includes(q) ? 'block' : 'none';
    });
  });

  // ---------- Global functions ----------
  window.zoomOut = function () {
    map?.setView([12.911734532969971, 100.89087891080237], 12);
  };

  window.changeBasemap = function () {
    const sel = document.getElementById('basemapSelect');
    if (!sel || !map) return;
    if (currentBasemap) map.removeLayer(currentBasemap);

    const type = sel.value;
    const layers = {
      satellite: esriImagery(),
      street   : osm(),
      terrain  : esriTopo(),
      dark     : cartoDark()
    };
    currentBasemap = layers[type] || layers.satellite;
    currentBasemap.addTo(map);
  };

  const basemapSelect = document.getElementById('basemapSelect');
  if (basemapSelect) {
    basemapSelect.addEventListener('change', window.changeBasemap);
  }

  function getRandomColor() {
    const letters = '0123456789ABCDEF';
    let color = '#';
    for (let i = 0; i < 6; i++) {
      color += letters[Math.floor(Math.random() * 16)];
    }
    return color;
  }

  let geoLayer = null;

  function loadGeoJSON() {
    fetch('data/pattayaPoly.geojson')
      .then(res => res.json())
      .then(data => {
        geoLayer = L.geoJSON(data, {
          style: feature => ({
            color: 'white',
            weight: 1,
            fillColor: getRandomColor(),
            fillOpacity: 0.3
          }),
          onEachFeature: (feature, layer) => {
            const name = feature.properties.Name || "ไม่มีชื่อ";
            layer.bindPopup(`<b>${name}</b>`);
          }
        }).addTo(map);
      })
      .catch(err => console.error("❌ โหลด GeoJSON ไม่ได้:", err));
  }

  const toggleBtn = document.getElementById('toggleBtn');
  let isShown = false;

  toggleBtn?.addEventListener('click', () => {
    if (!isShown) {
      loadGeoJSON();
      toggleBtn.classList.add('active');
      toggleBtn.textContent = "ขอบเขตพัทยา";
    } else {
      if (geoLayer) {
        map.removeLayer(geoLayer);
        geoLayer = null;
      }
      toggleBtn.classList.remove('active');
      toggleBtn.textContent = "ขอบเขตพัทยา";
    }
    isShown = !isShown;
  });

  let myMarker = null;
  let myOn = false;
  window.toggleMyLocation = function () {
    myOn = !myOn;
    const btn = document.getElementById('locateBtn');
    btn?.classList.toggle('active', myOn);
    if (!myOn) { if (myMarker) { map.removeLayer(myMarker); myMarker = null; } return; }

    if (!navigator.geolocation) {
      alert('เบราว์เซอร์ไม่รองรับการหาตำแหน่ง');
      myOn = false; btn?.classList.remove('active');
      return;
    }
    navigator.geolocation.getCurrentPosition(pos => {
      const icon = L.icon({ iconUrl: "https://cdn-icons-png.flaticon.com/512/684/684908.png", iconSize: [32, 32], iconAnchor: [16, 32] });
      if (myMarker) map.removeLayer(myMarker);
      myMarker = L.marker([pos.coords.latitude, pos.coords.longitude], { icon }).addTo(map).bindPopup('<strong>ตำแหน่งของคุณ</strong>');
      map.setView([pos.coords.latitude, pos.coords.longitude], 15);
    }, err => {
      alert('ไม่สามารถระบุตำแหน่งได้: ' + err.message);
      myOn = false; btn?.classList.remove('active');
    });
  };

  window.exportJSON = function () {
    const dataStr = JSON.stringify(cameras, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'pattaya-cctv.json'; a.click();
    URL.revokeObjectURL(url);
  };

  // ---------- Boot ----------
  window.addEventListener('load', () => {
    initMaps();
    // โหลดกล้องจาก cameras.json (จะ override bootstrapCams ถ้าโหลดสำเร็จ)
    loadCamerasFromJSON();
    // setInterval(checkAccidents, 2000);  // ปิดไว้ก่อน (ใช้ port 5001 แทน)
  });
})();

// ====== Controls under the player ======
const $video = document.getElementById('videoPlayer');
const $muteBtn = document.getElementById('muteBtn');
const $shotBtn = document.getElementById('screenshotBtn');
const $rawLink = document.getElementById('rawLink');

$muteBtn?.addEventListener('click', () => {
  if (!$video) return;
  $video.muted = !$video.muted;
  $muteBtn.textContent = $video.muted ? '🔇 Mute' : '🔊 Unmute';
});

$shotBtn?.addEventListener('click', () => {
  if (!$video || !$video.videoWidth) { alert('วิดีโอยังไม่พร้อม'); return; }
  try {
    const c = document.createElement('canvas');
    c.width = $video.videoWidth; c.height = $video.videoHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage($video, 0, 0, c.width, c.height);
    c.toBlob(blob => {
      if (!blob) { alert('จับภาพไม่สำเร็จ'); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `snapshot-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, 'image/png');
  } catch {
    alert('ไม่สามารถจับภาพจากสตรีมนี้ได้ (อาจติด CORS ของวิดีโอข้ามโดเมน).');
  }
});

function setRawLink(hlsUrl) {
  if (!$rawLink) return;
  if (hlsUrl) {
    $rawLink.href = hlsUrl;
    $rawLink.classList.remove('is-disabled');
  } else {
    $rawLink.removeAttribute('href');
    $rawLink.classList.add('is-disabled');
  }
}

function setCamView(mode) {
  const listPanel = document.getElementById('cameraList');
  const wrap = document.getElementById('cameraItems');
  listPanel.classList.remove('view-grid');
  wrap.classList.remove('compact');
  if (mode === 'grid') listPanel.classList.add('view-grid');
  else if (mode === 'compact') wrap.classList.add('compact');
  localStorage.setItem('camView', mode);
}
window.addEventListener('DOMContentLoaded', () => {
  setCamView(localStorage.getItem('camView') || 'grid');
});

// ============================
// YOLO Accident API
// ============================
async function checkAccidents() {
  try {
    const res = await fetch("http://localhost:5000/accidents");
    const data = await res.json();

    cameras.forEach((cam, i) => {
      if (data[i] === true) {
        markers[i].setIcon(L.icon({
          iconUrl: "https://cdn-icons-png.flaticon.com/512/565/565547.png",
          iconSize: [36, 36],
          iconAnchor: [18, 36]
        }));
        markers[i].bindPopup(`
          <b>🚨 ACCIDENT DETECTED</b><br>
          ${cam.name}
        `);
        console.log("ACCIDENT:", cam.name);
      }
    });
  } catch(e) {
    console.log("API error");
  }
}