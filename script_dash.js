console.log('🚀 Dashboard starting...');

// ================================================================
// GLOBAL VARIABLES
// ================================================================
var map, heat_map, heatmapOn = true;
var markers = [];
var allDataRaw = [];
var allData = {};        // dynamic — ปีจาก DB
var currentYear = 'all';
var initialCenter = [12.962125659841195, 100.97755083677181];
var initialZoom = 12;
var charts = {};
var monthlyData = {};    // dynamic — ปีจาก DB

// Time Series Variables
let currentMonthIndex = -1;
let totalMonths = 12;    // จะคำนวณใหม่หลังโหลดข้อมูล
let isPlaying = false;
let playInterval = null;
let playSpeed = 800;

// ================================================================
// DATA LOADING & PROCESSING
// ================================================================

function loadData() {
    console.log('📡 Loading data from API...');
    const loadingStatus = document.getElementById('loadingStatus');
    if (loadingStatus) loadingStatus.textContent = 'กำลังเชื่อมต่อ API...';

    const url = 'http://localhost:5001/db/heatmap';

    fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } })
    .then(response => {
        console.log('📡 Response Status:', response.status);
        console.log('📡 Response Headers:', {
            contentType: response.headers.get('content-type'),
            server: response.headers.get('server')
        });
        const contentType = response.headers.get('content-type');
        if (!contentType || !contentType.includes('application/json')) {
            return response.text().then(text => {
                console.error('❌ Response is not JSON. Raw response:', text);
                throw new Error('Server returned non-JSON response.');
            });
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        return response.json();
    })
    .then(result => {
        console.log('📊 API Response received:', {
            success: result.success,
            count: result.count,
            dataLength: result.data ? result.data.length : 0
        });
        if (!result.success) throw new Error(result.error || 'API Error');
        if (!result.data || result.data.length === 0) throw new Error('ไม่มีข้อมูลในฐานข้อมูล');

        allDataRaw = result.data.map(d => ({
            id: d.id,
            camera_id: d.camera_id,
            timestamp: d.timestamp,
            lat: parseFloat(d.lat || d.latitude || 0),
            lon: parseFloat(d.lon || d.longitude || d.lng || 0),
            weight: parseFloat(d.weight || 1)
        })).filter(d => {
            const ok = d.lat !== 0 && d.lon !== 0 && !isNaN(d.lat) && !isNaN(d.lon)
                       && Math.abs(d.lat) <= 90 && Math.abs(d.lon) <= 180;
            if (!ok) console.warn('⚠️ Invalid coordinates filtered:', d);
            return ok;
        });

        console.log('📊 Valid records after filtering:', allDataRaw.length);
        if (allDataRaw.length === 0) throw new Error('ข้อมูลทั้งหมดมีพิกัดไม่ถูกต้อง');

        processData();
        setCurrentView('all');

        const loadingOverlay = document.getElementById('loadingOverlay');
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
        console.log('✅ Dashboard ready!');
    })
    .catch(error => {
        console.error('❌ Error loading data:', error);
        console.error('❌ Error stack:', error.stack);
        const loadingStatus = document.getElementById('loadingStatus');
        if (loadingStatus) {
            loadingStatus.innerHTML = `
                <div style="color:#f56565;text-align:center;">
                    <strong>เกิดข้อผิดพลาด:</strong><br>${error.message}<br>
                    <small style="color:#cbd5e0;margin-top:8px;display:block;">กรุณาเปิด Console (F12) เพื่อดูรายละเอียด</small>
                </div>`;
        }
        setTimeout(() => {
            const ov = document.getElementById('loadingOverlay');
            if (ov) ov.classList.add('hidden');
        }, 5000);
    });
}

function processData() {
    console.log('🔄 Processing data...');

    // สร้าง allData / monthlyData แบบ dynamic ตามปีที่มีจริงใน DB
    allData = {};
    monthlyData = {};

    allDataRaw.forEach(item => {
        const date  = new Date(item.timestamp);
        const year  = date.getFullYear();
        const month = date.getMonth();

        if (!allData[year])     allData[year]     = [];
        if (!monthlyData[year]) monthlyData[year] = Array(12).fill(0);

        allData[year].push([item.lat, item.lon, item.weight]);
        monthlyData[year][month]++;
    });

    const years = getYears();
    totalMonths = years.length * 12;

    console.log('✅ Data processed:', Object.fromEntries(years.map(y => [y, allData[y].length])));

    // อัปเดตปุ่มกรองปีให้ตรงกับข้อมูลจริง
    updateYearFilterButtons(years);
}

// ================================================================
// HELPER — ปีที่มีข้อมูล (เรียงจากน้อยไปมาก)
// ================================================================
function getYears() {
    return Object.keys(allData).map(Number).sort((a, b) => a - b);
}

// ================================================================
// DATA RETRIEVAL FUNCTIONS
// ================================================================

function getCurrentData() {
    if (currentMonthIndex !== -1) return getDataForMonth(currentMonthIndex);
    if (currentYear === 'all')    return Object.values(allData).flat();
    return allData[currentYear] || [];
}

function getDataForMonth(monthIndex) {
    const years = getYears();
    if (!years.length) return [];
    const year  = years[Math.floor(monthIndex / 12)];
    const month = monthIndex % 12;
    if (!year) return [];

    return allDataRaw
        .filter(item => {
            const d = new Date(item.timestamp);
            return d.getFullYear() === year && d.getMonth() === month;
        })
        .map(item => [item.lat, item.lon, item.weight]);
}

// ================================================================
// VIEW MANAGEMENT
// ================================================================

function setCurrentView(viewType, index = -1) {
    if (viewType === 'time_series') {
        currentMonthIndex = index;
        currentYear = 'all';
    } else {
        currentMonthIndex = -1;
        currentYear = viewType;
    }
    updateUIForTimeSeries();
    updateYearButtons();
    updateStats();
    updateMap();
}

// ================================================================
// UPDATE YEAR FILTER BUTTONS (dynamic)
// ================================================================

function updateYearFilterButtons(years) {
    const container = document.querySelector('.year-selector');
    if (!container) return;

    let html = `<button class="year-selector-btn active" data-year="all">ทั้งหมด</button>`;
    years.forEach(y => {
        html += `<button class="year-selector-btn" data-year="${y}">${y}</button>`;
    });
    container.innerHTML = html;

    container.querySelectorAll('.year-selector-btn').forEach(btn => {
        btn.addEventListener('click', function () {
            setCurrentView(this.dataset.year);
            const modal = document.getElementById('dashboardModal');
            if (modal && modal.classList.contains('active')) setTimeout(() => createCharts(), 100);
        });
    });
}

// ================================================================
// STATISTICS UPDATE
// ================================================================

function updateStats() {
    const data       = getCurrentData();
    const dataLength = data.length;
    const years      = getYears();

    if (document.getElementById('totalAccidents'))
        document.getElementById('totalAccidents').textContent = dataLength;

    const monthCount = (currentYear === 'all' && currentMonthIndex === -1) ? (years.length * 12 || 1)
                     : (currentMonthIndex !== -1 ? 1 : 12);
    if (document.getElementById('avgMonth'))
        document.getElementById('avgMonth').textContent = (dataLength / monthCount).toFixed(1);

    const mNames = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    let peakData;
    if (currentYear === 'all' && currentMonthIndex === -1) {
        peakData = Array(12).fill(0).map((_, i) =>
            years.reduce((s, y) => s + (monthlyData[y] ? monthlyData[y][i] : 0), 0));
    } else if (currentMonthIndex !== -1) {
        peakData = [dataLength];
    } else {
        peakData = monthlyData[currentYear] || Array(12).fill(0);
    }
    const maxIdx = peakData.indexOf(Math.max(...peakData));
    if (document.getElementById('peakMonth'))
        document.getElementById('peakMonth').textContent =
            currentMonthIndex !== -1 ? mNames[currentMonthIndex % 12] : mNames[maxIdx];

    let trend = 0;
    if (currentYear === 'all' && currentMonthIndex === -1 && years.length >= 2) {
        const first = allData[years[0]].length, last = allData[years[years.length-1]].length;
        trend = first > 0 ? ((last - first) / first * 100).toFixed(1) : 0;
    } else if (currentMonthIndex > 0) {
        const prev = getDataForMonth(currentMonthIndex - 1).length;
        trend = prev > 0 ? ((dataLength - prev) / prev * 100).toFixed(1) : 0;
    }
    const trendEl = document.getElementById('trendPercent');
    if (trendEl) {
        trendEl.textContent = (trend > 0 ? '+' : '') + trend + '%';
        const wrap = trendEl.closest('.stat-trend');
        if (wrap) { wrap.classList.remove('up','down','neutral'); wrap.classList.add(trend > 0 ? 'up' : trend < 0 ? 'down' : 'neutral'); }
    }

    const totalAll = Object.values(allData).reduce((s, a) => s + a.length, 0);
    if (document.getElementById('totalAllYears')) document.getElementById('totalAllYears').textContent = totalAll + ' จุด';
    if (document.getElementById('avgYear'))       document.getElementById('avgYear').textContent = Math.round(totalAll / Math.max(years.length,1)) + ' ครั้ง';

    // Time Series Stats in Sidebar
    if (currentMonthIndex !== -1) {
        if (document.getElementById('monthAccidents')) document.getElementById('monthAccidents').textContent = dataLength;

        let cumulative = 0;
        for (let i = 0; i <= currentMonthIndex; i++) cumulative += getDataForMonth(i).length;
        if (document.getElementById('cumulativeAccidents')) document.getElementById('cumulativeAccidents').textContent = cumulative;

        if (document.getElementById('yearProgress'))
            document.getElementById('yearProgress').textContent = Math.round(((currentMonthIndex % 12 + 1) / 12) * 100) + '%';

        if (document.getElementById('avgComparison'))
            document.getElementById('avgComparison').textContent = (cumulative / (currentMonthIndex + 1)).toFixed(1);

        const trendInd = document.getElementById('trendIndicator');
        if (trendInd) {
            if (currentMonthIndex === 0) {
                trendInd.className = 'stat-trend neutral';
                trendInd.innerHTML = '<span>—</span><span>เดือนแรก</span>';
            } else {
                const prev = getDataForMonth(currentMonthIndex - 1).length;
                const diff = dataLength - prev;
                const pct  = prev > 0 ? ((diff / prev) * 100).toFixed(1) : 0;
                trendInd.className = 'stat-trend ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : 'neutral');
                trendInd.innerHTML = diff > 0 ? `<span>↗</span><span>+${diff} (+${pct}%)</span>`
                                   : diff < 0 ? `<span>↘</span><span>${diff} (${pct}%)</span>`
                                   : `<span>—</span><span>ไม่เปลี่ยนแปลง</span>`;
            }
        }
    }

    console.log(' Stats updated');
}

// ================================================================
// MAP UPDATE
// ================================================================

function updateMap() {
    console.log('🗺 Updating map...');
    if (heat_map) map.removeLayer(heat_map);

    const data = getCurrentData();
    if (data.length === 0) { console.warn('⚠️ No data to display'); return; }

    const radius  = document.getElementById('radiusSlider')  ? parseInt(document.getElementById('radiusSlider').value)  : 40;
    const blur    = document.getElementById('blurSlider')    ? parseInt(document.getElementById('blurSlider').value)    : 40;
    const opacity = document.getElementById('opacitySlider') ? parseInt(document.getElementById('opacitySlider').value) / 100 : 0.6;

    heat_map = L.heatLayer(data, {
        minOpacity: opacity, maxZoom: 18, radius, blur,
        gradient: { 0.0: 'blue', 0.5: 'lime', 0.7: 'yellow', 1.0: 'red' }
    });
    if (heatmapOn) heat_map.addTo(map);
    console.log('✅ Map updated with', data.length, 'points');
}

// ================================================================
// MAP INITIALIZATION
// ================================================================

console.log('🗺 Initializing map...');
map = L.map('map', { zoomControl: false }).setView(initialCenter, initialZoom);
L.control.zoom({ position: 'topright' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap contributors'
}).addTo(map);
console.log('✅ Map initialized');
loadData();

// ================================================================
// YEAR FILTER BUTTONS
// ================================================================

function updateYearButtons() {
    document.querySelectorAll('.year-btn, .year-selector-btn').forEach(b => {
        b.classList.remove('active');
        if (b.dataset.year === String(currentYear) && currentMonthIndex === -1) b.classList.add('active');
    });
}

document.querySelectorAll('.year-btn, .year-selector-btn').forEach(btn => {
    btn.addEventListener('click', function () {
        setCurrentView(this.dataset.year);
        const modal = document.getElementById('dashboardModal');
        if (modal && modal.classList.contains('active')) setTimeout(() => createCharts(), 100);
    });
});

// ================================================================
// SIDEBAR CONTROLS
// ================================================================

const closeSidebar = document.getElementById('closeSidebar');
if (closeSidebar) {
    closeSidebar.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        console.log('🔴 Close sidebar clicked');
        const sb = document.getElementById('sidebar');
        if (sb) { sb.classList.add('collapsed'); console.log('✅ Sidebar collapsed'); }
        else console.error('❌ Sidebar element not found');
    });
} else { console.warn('⚠️ closeSidebar button not found'); }

const toggleOpen = document.getElementById('toggleOpen');
if (toggleOpen) {
    toggleOpen.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        console.log('📖 Toggle sidebar open clicked');
        const sb = document.getElementById('sidebar');
        if (sb) { sb.classList.remove('collapsed'); console.log('✅ Sidebar opened'); }
        else console.error('❌ Sidebar element not found');
    });
} else { console.warn('⚠️ toggleOpen button not found'); }

const backHome = document.getElementById('backHome');
if (backHome) {
    backHome.addEventListener('click', e => { e.preventDefault(); console.log('🏠 Back home clicked'); window.location.href = 'index.html'; });
} else { console.warn('⚠️ backHome button not found'); }

// ================================================================
// HEATMAP CONTROLS
// ================================================================

const toggleHeatmap = document.getElementById('toggleHeatmap');
if (toggleHeatmap) {
    toggleHeatmap.addEventListener('click', function () {
        if (heatmapOn) { if (heat_map) map.removeLayer(heat_map); this.innerHTML = '<span></span><span>แสดง Heatmap</span>'; }
        else           { if (heat_map) heat_map.addTo(map);        this.innerHTML = '<span></span><span>ซ่อน Heatmap</span>'; }
        heatmapOn = !heatmapOn;
    });
}

const resetView = document.getElementById('resetView');
if (resetView) resetView.addEventListener('click', () => map.setView(initialCenter, initialZoom));

map.on('zoomend', () => console.log('🔍 Current zoom level:', map.getZoom()));

const zoomInBtn  = document.querySelector('.leaflet-control-zoom-in');
const zoomOutBtn = document.querySelector('.leaflet-control-zoom-out');
if (zoomInBtn)  zoomInBtn.addEventListener('click',  () => console.log('➕ Zoom in clicked'));
if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => console.log('➖ Zoom out clicked'));

// ================================================================
// HEATMAP SLIDERS
// ================================================================

const radiusSlider = document.getElementById('radiusSlider');
if (radiusSlider) radiusSlider.addEventListener('input', function () {
    const el = document.getElementById('radiusValue'); if (el) el.textContent = this.value; updateMap();
});

const blurSlider = document.getElementById('blurSlider');
if (blurSlider) blurSlider.addEventListener('input', function () {
    const el = document.getElementById('blurValue'); if (el) el.textContent = this.value; updateMap();
});

const opacitySlider = document.getElementById('opacitySlider');
if (opacitySlider) opacitySlider.addEventListener('input', function () {
    const el = document.getElementById('opacityValue'); if (el) el.textContent = this.value; updateMap();
});

// ================================================================
// ANALYTICS DASHBOARD MODAL
// ================================================================

const viewAnalytics = document.getElementById('viewAnalytics');
if (viewAnalytics) {
    viewAnalytics.addEventListener('click', function (e) {
        e.preventDefault();
        console.log('🎯 Opening Analytics Dashboard...');
        const modal = document.getElementById('dashboardModal');
        if (!modal) { console.error('❌ dashboardModal element not found!'); alert('Error: Dashboard modal not found'); return; }
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
        setTimeout(() => { console.log('📊 Creating charts after modal is visible...'); createCharts(); }, 350);
    });
} else { console.warn('⚠️ viewAnalytics button not found'); }

const closeDashboard = document.getElementById('closeDashboard');
if (closeDashboard) {
    closeDashboard.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        console.log('❌ Closing Analytics Dashboard...');
        const modal = document.getElementById('dashboardModal');
        if (modal) { modal.classList.remove('active'); document.body.style.overflow = ''; console.log('✅ Dashboard closed'); }
        else console.error('❌ dashboardModal element not found!');
    });
} else { console.warn('⚠️ closeDashboard button not found'); }

const dashboardModal = document.getElementById('dashboardModal');
if (dashboardModal) {
    dashboardModal.addEventListener('click', function (e) {
        if (e.target === this) { this.classList.remove('active'); document.body.style.overflow = ''; console.log('✅ Dashboard closed (clicked outside)'); }
    });
}

// ================================================================
// CHART.JS FUNCTIONS
// ================================================================

function createCharts() {
    console.log('📊 Creating charts...');
    if (typeof Chart === 'undefined') {
        console.error('❌ Chart.js is not loaded!');
        alert('Error: Chart.js library not loaded.');
        return;
    }

    Object.keys(charts).forEach(k => { try { if (charts[k]) { charts[k].destroy(); console.log(`🗑️ Destroyed chart: ${k}`); } } catch (e) { console.warn('Could not destroy chart:', k, e); } });

    const mNames = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    const years  = getYears();
    const COLORS = [
        'rgba(59,130,246,0.8)','rgba(16,185,129,0.8)','rgba(239,68,68,0.8)',
        'rgba(245,158,11,0.8)','rgba(139,92,246,0.8)','rgba(236,72,153,0.8)'
    ];

    // Chart 1: Monthly Trend
    const monthlyCtx = document.getElementById('monthlyChart');
    if (!monthlyCtx) { console.error('❌ Canvas "monthlyChart" not found!'); }
    else {
        try {
            const dataset = currentYear === 'all'
                ? mNames.map((_, i) => years.reduce((s, y) => s + (monthlyData[y] ? monthlyData[y][i] : 0), 0))
                : (monthlyData[currentYear] || Array(12).fill(0));
            charts.monthly = new Chart(monthlyCtx, {
                type: 'line',
                data: { labels: mNames, datasets: [{ label: 'จำนวนอุบัติเหตุ', data: dataset,
                    borderColor: 'rgb(239,68,68)', backgroundColor: 'rgba(239,68,68,0.1)', tension: 0.4, fill: true }] },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { display: true, labels: { color: '#e5e7eb', font: { size: 14 } } },
                        title:  { display: true, text: 'การเปรียบเทียบรายเดือน', color: '#e5e7eb', font: { size: 16, weight: 'bold' } }
                    },
                    scales: {
                        y: { beginAtZero: true, ticks: { color: '#9ca3af', font: { size: 12 } }, grid: { color: 'rgba(75,85,99,0.3)' } },
                        x: { ticks: { color: '#9ca3af', font: { size: 12 } }, grid: { color: 'rgba(75,85,99,0.3)' } }
                    }
                }
            });
            console.log('✅ Monthly chart created successfully');
        } catch (e) { console.error('❌ Error creating monthly chart:', e); }
    }

    // Chart 2: Yearly Comparison (dynamic)
    const yearlyCtx = document.getElementById('yearlyChart');
    if (!yearlyCtx) { console.error('❌ Canvas "yearlyChart" not found!'); }
    else {
        try {
            charts.yearly = new Chart(yearlyCtx, {
                type: 'bar',
                data: {
                    labels: years.map(String),
                    datasets: [{ label: 'จำนวนอุบัติเหตุ',
                        data: years.map(y => allData[y].length),
                        backgroundColor: years.map((_, i) => COLORS[i % COLORS.length]),
                        borderColor:     years.map((_, i) => COLORS[i % COLORS.length].replace('0.8','1')),
                        borderWidth: 2 }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, labels: { color: '#e5e7eb', font: { size: 14 } } } },
                    scales: {
                        y: { beginAtZero: true, ticks: { color: '#9ca3af', font: { size: 12 } }, grid: { color: 'rgba(75,85,99,0.3)' } },
                        x: { ticks: { color: '#9ca3af', font: { size: 12 } }, grid: { color: 'rgba(75,85,99,0.3)' } }
                    }
                }
            });
            console.log('✅ Yearly chart created successfully');
        } catch (e) { console.error('❌ Error creating yearly chart:', e); }
    }

    // Chart 3: Pie Chart (dynamic)
    const pieCtx = document.getElementById('pieChart');
    if (!pieCtx) { console.error('❌ Canvas "pieChart" not found!'); }
    else {
        try {
            charts.pie = new Chart(pieCtx, {
                type: 'pie',
                data: {
                    labels: years.map(String),
                    datasets: [{ data: years.map(y => allData[y].length), backgroundColor: years.map((_, i) => COLORS[i % COLORS.length]) }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, position: 'bottom', labels: { color: '#e5e7eb', font: { size: 12 } } } }
                }
            });
            console.log('✅ Pie chart created successfully');
        } catch (e) { console.error('❌ Error creating pie chart:', e); }
    }

    // Chart 4: Moving Average (dynamic)
    const maCtx = document.getElementById('maChart');
    if (!maCtx) { console.error('❌ Canvas "maChart" not found!'); }
    else {
        try {
            const allMonths = [], labels = [];
            years.forEach(y => { for (let m = 0; m < 12; m++) { allMonths.push(monthlyData[y] ? monthlyData[y][m] : 0); labels.push(`${mNames[m]} ${y}`); } });
            const movingAvg = allMonths.map((_, i) => i < 2 ? null : ((allMonths[i-2] + allMonths[i-1] + allMonths[i]) / 3).toFixed(1));
            charts.ma = new Chart(maCtx, {
                type: 'line',
                data: { labels, datasets: [
                    { label: 'จำนวนจริง', data: allMonths, borderColor: 'rgba(156,163,175,0.5)', backgroundColor: 'transparent', tension: 0.1 },
                    { label: 'Moving Avg (3m)', data: movingAvg, borderColor: 'rgb(239,68,68)', backgroundColor: 'rgba(239,68,68,0.1)', tension: 0.4, borderWidth: 2 }
                ]},
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, labels: { color: '#e5e7eb', font: { size: 12 } } } },
                    scales: {
                        y: { beginAtZero: true, ticks: { color: '#9ca3af', font: { size: 10 } }, grid: { color: 'rgba(75,85,99,0.3)' } },
                        x: { ticks: { color: '#9ca3af', font: { size: 8 }, maxRotation: 45, minRotation: 45 }, grid: { color: 'rgba(75,85,99,0.3)' } }
                    }
                }
            });
            console.log('✅ Moving average chart created successfully');
        } catch (e) { console.error('❌ Error creating MA chart:', e); }
    }

    // Chart 5: Grouped Bar per year (dynamic)
    const heatmapCtx = document.getElementById('heatmapChart');
    if (!heatmapCtx) { console.error('❌ Canvas "heatmapChart" not found!'); }
    else {
        try {
            charts.heatmap = new Chart(heatmapCtx, {
                type: 'bar',
                data: {
                    labels: mNames,
                    datasets: years.map((y, i) => ({ label: String(y), data: monthlyData[y] || Array(12).fill(0), backgroundColor: COLORS[i % COLORS.length] }))
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, position: 'top', labels: { color: '#e5e7eb', font: { size: 12 } } } },
                    scales: {
                        y: { beginAtZero: true, stacked: false, ticks: { color: '#9ca3af', font: { size: 10 } }, grid: { color: 'rgba(75,85,99,0.3)' } },
                        x: { stacked: false, ticks: { color: '#9ca3af', font: { size: 10 } }, grid: { color: 'rgba(75,85,99,0.3)' } }
                    }
                }
            });
            console.log('✅ Heatmap chart created successfully');
        } catch (e) { console.error('❌ Error creating heatmap chart:', e); }
    }

    updateDashboardStats();
    console.log('✅ All charts creation completed');
}

// ================================================================
// UPDATE DASHBOARD STATS
// ================================================================

function updateDashboardStats() {
    console.log('📊 Updating dashboard stats...');
    const years    = getYears();
    const totalAll = Object.values(allData).reduce((s, a) => s + a.length, 0);
    const nMonths  = years.length * 12 || 1;
    const avgMonth = (totalAll / nMonths).toFixed(1);

    const allMonths = [];
    years.forEach(y => { for (let m = 0; m < 12; m++) allMonths.push(monthlyData[y] ? monthlyData[y][m] : 0); });

    const mean     = totalAll / nMonths;
    const variance = allMonths.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / nMonths;
    const stdDev   = Math.sqrt(variance).toFixed(2);

    const mNames = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
    const maxVal = Math.max(...allMonths), maxI = allMonths.indexOf(maxVal);
    const minVal = Math.min(...allMonths), minI = allMonths.indexOf(minVal);

    const firstLen  = allData[years[0]] ? allData[years[0]].length : 0;
    const lastLen   = allData[years[years.length-1]] ? allData[years[years.length-1]].length : 0;
    const yoyChange = firstLen > 0 ? (((lastLen - firstLen) / firstLen) * 100).toFixed(1) : 0;
    const overallTrend = yoyChange > 5 ? 'เพิ่มขึ้น ↗' : yoyChange < -5 ? 'ลดลง ↘' : 'คงที่';

    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('totalAll',     totalAll.toLocaleString());
    set('avgMonth',     avgMonth);
    set('stdDev',       stdDev);
    set('maxMonth',     years[Math.floor(maxI/12)] ? `${mNames[maxI%12]} ${years[Math.floor(maxI/12)]}` : '-');
    set('maxValue',     maxVal);
    set('minMonth',     years[Math.floor(minI/12)] ? `${mNames[minI%12]} ${years[Math.floor(minI/12)]}` : '-');
    set('overallTrend', overallTrend);
    set('variance',     variance.toFixed(2));

    const yoyEl = document.getElementById('yoyChange');
    if (yoyEl) {
        yoyEl.textContent = (yoyChange > 0 ? '+' : '') + yoyChange + '%';
        yoyEl.style.color = yoyChange > 0 ? '#ef4444' : yoyChange < 0 ? '#10b981' : '#9ca3af';
    }
    console.log('✅ Dashboard stats updated');
}

// ================================================================
// TIME SERIES CONTROLS
// ================================================================

function updateUIForTimeSeries() {
    const mNames = ["มกราคม","กุมภาพันธ์","มีนาคม","เมษายน","พฤษภาคม","มิถุนายน",
                    "กรกฎาคม","สิงหาคม","กันยายน","ตุลาคม","พฤศจิกายน","ธันวาคม"];
    const years = getYears();

    const currentMonthEl   = document.getElementById("currentMonth");
    const monthCountEl     = document.getElementById("monthCount");
    const timelineSliderEl = document.getElementById("timelineSlider");
    const timelineControlsEl = document.getElementById('timelineControls');
    const timeInfoBoxEl    = document.getElementById('timeInfoBox');
    const timeInfoMonthEl  = document.getElementById('timeInfoMonth');
    const timeInfoCountEl  = document.getElementById('timeInfoCount');

    if (currentMonthIndex === -1) {
        if (currentMonthEl)   currentMonthEl.textContent = 'ข้อมูลรวมทั้งหมด';
        if (monthCountEl)     monthCountEl.textContent   = years.length > 0 ? `${years.length} ปี (${years[0]}-${years[years.length-1]})` : '-';
        if (timelineSliderEl) timelineSliderEl.value     = -1;
        if (timelineControlsEl) timelineControlsEl.classList.add('hidden');
        if (timeInfoBoxEl)    timeInfoBoxEl.classList.remove('active');
        return;
    }

    const year  = years[Math.floor(currentMonthIndex / 12)];
    const month = currentMonthIndex % 12;

    if (currentMonthEl)   currentMonthEl.textContent = year ? `${mNames[month]} ${year}` : '-';
    if (monthCountEl)     monthCountEl.textContent   = `เดือนที่ ${currentMonthIndex + 1} จาก ${totalMonths}`;
    if (timelineSliderEl) timelineSliderEl.value     = currentMonthIndex;
    if (timelineControlsEl) timelineControlsEl.classList.remove('hidden');
    if (timeInfoBoxEl)    timeInfoBoxEl.classList.add('active');

    document.querySelectorAll(".month-marker").forEach((m, i) => { m.classList.remove("active"); if (i === month) m.classList.add("active"); });

    if (timeInfoMonthEl) timeInfoMonthEl.textContent = year ? `${mNames[month]} ${year}` : '-';
    if (timeInfoCountEl) timeInfoCountEl.textContent = `${getDataForMonth(currentMonthIndex).length} ครั้ง`;

    console.log(`⏰ Time Series: ${mNames[month]} ${year}`);
}

function togglePlay() {
    const btn = document.getElementById("playPause");
    if (isPlaying) {
        clearInterval(playInterval); playInterval = null;
        if (btn) { btn.innerHTML = '▶️<span>เล่น</span>'; btn.classList.remove('playing'); }
    } else {
        if (currentMonthIndex === -1) currentMonthIndex = 0;
        playInterval = setInterval(() => {
            if (currentMonthIndex < totalMonths - 1) { currentMonthIndex++; setCurrentView('time_series', currentMonthIndex); }
            else togglePlay();
        }, playSpeed);
        if (btn) { btn.innerHTML = '⏸️<span>หยุด</span>'; btn.classList.add('playing'); }
    }
    isPlaying = !isPlaying;
}

// ================================================================
// SIDEBAR & TIME SERIES EVENT LISTENERS
// ================================================================

const toggleSidebar = document.getElementById("toggleSidebar");
if (toggleSidebar) toggleSidebar.addEventListener("click", function () {
    const sb = document.getElementById("sidebar"); if (sb) sb.classList.toggle("collapsed"); console.log('🔄 Sidebar toggled (X button)');
});

const toggleDesktop = document.getElementById("toggleDesktop");
if (toggleDesktop) toggleDesktop.addEventListener("click", function () {
    const sb = document.getElementById("sidebar"); if (sb) sb.classList.toggle("collapsed"); console.log('🔄 Sidebar toggled (hamburger button)');
});

const timelineSlider = document.getElementById("timelineSlider");
if (timelineSlider) timelineSlider.addEventListener("input", function (e) {
    if (isPlaying) togglePlay(); setCurrentView('time_series', parseInt(e.target.value));
});

const prevMonth = document.getElementById("prevMonth");
if (prevMonth) prevMonth.addEventListener("click", function () {
    if (isPlaying) togglePlay();
    if (currentMonthIndex === -1) setCurrentView('time_series', totalMonths - 1);
    else if (currentMonthIndex > 0) setCurrentView('time_series', currentMonthIndex - 1);
});

const nextMonth = document.getElementById("nextMonth");
if (nextMonth) nextMonth.addEventListener("click", function () {
    if (isPlaying) togglePlay();
    if (currentMonthIndex === -1) setCurrentView('time_series', 0);
    else if (currentMonthIndex < totalMonths - 1) setCurrentView('time_series', currentMonthIndex + 1);
});

const playPause = document.getElementById("playPause");
if (playPause) playPause.addEventListener("click", togglePlay);

document.querySelectorAll('.speed-btn').forEach(btn => {
    btn.addEventListener('click', function () {
        document.querySelectorAll('.speed-btn').forEach(b => b.classList.remove('active'));
        this.classList.add('active');
        playSpeed = parseInt(this.dataset.speed);
        if (isPlaying) { togglePlay(); togglePlay(); }
    });
});

const toggleTimeSeries = document.getElementById('toggleTimeSeries');
if (toggleTimeSeries) {
    toggleTimeSeries.addEventListener('click', function () {
        if (currentMonthIndex === -1) setCurrentView('time_series', 0);
        else { setCurrentView('all'); if (isPlaying) togglePlay(); }
    });
}

// ================================================================
// UTILITY FUNCTIONS
// ================================================================

function debugData() {
    const years = getYears();
    console.log('=== DEBUG DATA ===');
    console.log('Years in DB:', years);
    console.log('Current Year:', currentYear);
    console.log('Current Month Index:', currentMonthIndex);
    console.log('Total Raw Data:', allDataRaw.length);
    console.log('Data by Year:', Object.fromEntries(years.map(y => [y, allData[y].length])));
    console.log('Monthly Data:', monthlyData);
    console.log('Current View Data:', getCurrentData().length);
    console.log('Is Playing:', isPlaying);
    console.log('Play Speed:', playSpeed);
    console.log('Charts:', Object.keys(charts));
    console.log('==================');
}
window.debugDashboard = debugData;

// ================================================================
// KEYBOARD SHORTCUTS
// ================================================================

document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
        const modal = document.getElementById('dashboardModal');
        if (modal && modal.classList.contains('active')) { modal.classList.remove('active'); document.body.style.overflow = ''; console.log('✅ Dashboard closed (ESC key)'); }
    }
    if (e.key === ' ' && currentMonthIndex !== -1) { e.preventDefault(); togglePlay(); }
    if (currentMonthIndex !== -1) {
        if (e.key === 'ArrowLeft')  { e.preventDefault(); if (isPlaying) togglePlay(); if (currentMonthIndex > 0) setCurrentView('time_series', currentMonthIndex - 1); }
        if (e.key === 'ArrowRight') { e.preventDefault(); if (isPlaying) togglePlay(); if (currentMonthIndex < totalMonths - 1) setCurrentView('time_series', currentMonthIndex + 1); }
    }
});

// ================================================================
// PERFORMANCE MONITORING
// ================================================================

window.addEventListener('load', function () {
    console.log('📊 Dashboard Performance:');
    if (window.performance && window.performance.timing) {
        const t = window.performance.timing;
        console.log(`  ⏱️ Page Load: ${t.loadEventEnd - t.navigationStart}ms`);
        console.log(`  🌐 Network: ${t.responseEnd - t.requestStart}ms`);
        console.log(`  🎨 Render: ${t.domComplete - t.domLoading}ms`);
    }
});

// ================================================================
// ERROR HANDLER
// ================================================================

window.addEventListener('error', function (e) {
    console.error('❌ Global Error:', e.error);
    console.error('   Message:', e.message);
    console.error('   File:', e.filename);
    console.error('   Line:', e.lineno);
});

console.log('✅ Dashboard script loaded successfully!');
console.log('💡 Tips:');
console.log('   - Type debugDashboard() in console to see data state');
console.log('   - Press ESC to close Analytics Dashboard');
console.log('   - Use Arrow Keys to navigate time series');
console.log('   - Press Space to play/pause time series');