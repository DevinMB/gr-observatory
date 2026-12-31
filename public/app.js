import { VirtualSkyline } from '/skyline.js';

const GR_CENTER = [42.9634, -85.6681];

const state = {
  cameras: [],
  filteredCameras: [],
  camFreshness: {},
  camFilter: 'skyline',
  camSearch: '',
  telemetry: null,
  airspace: null,
  seismic: null,
  outages: null,
  transit: null,
  diary: null,
  news: null,
  newsFilter: 'all',
  radar: { host: '', frames: [], idx: 0, playing: false, timer: null, layer: null },
  layersVisible: { cameras: true, aircraft: true, outages: true, buses: false, radar: true, seismic: true },
  modalCamId: null,
  modalTimer: null,
  skylineTimer: null,
  fbCategory: 'Feature Idea',
  diaryTab: 'habits',
  toastTimer: null,
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------- Lightweight 30-Day Habit Tracker & Toast ----------
function trackEvent(kind, target = '', detail = '') {
  try {
    fetch('/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, target, detail }),
      keepalive: true,
    }).catch(() => {});
  } catch (_) {}
}

function showToast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.borderColor = isError ? 'rgba(255, 69, 58, 0.55)' : 'rgba(48, 209, 88, 0.45)';
  el.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

// ---------- Clock & Time Formatters ----------
function updateClock() {
  const now = new Date();
  $('#liveClock').textContent = now.toLocaleTimeString('en-US', {
    timeZone: 'America/Detroit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
}
setInterval(updateClock, 1000);
updateClock();

function fmtClockEst(dateInput) {
  if (!dateInput) return '—';
  const d = typeof dateInput === 'number'
    ? new Date(dateInput > 1e12 ? dateInput : dateInput * 1000)
    : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', {
    timeZone: 'America/Detroit',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fmtIsoLocalTime(isoLocal) {
  // Open-Meteo local ISO like "2026-12-31T08:14"
  if (!isoLocal || !isoLocal.includes('T')) return '—';
  const [hStr, mStr] = isoLocal.split('T')[1].split(':');
  const h = Number(hStr);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${mStr} ${ampm}`;
}

function relTime(ts) {
  if (!ts) return '';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function degToCompass(deg) {
  if (deg == null) return '';
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return dirs[Math.round(((deg % 360) / 22.5)) % 16];
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- Mini SVG Sparkline Helper ----------
function drawSparkline(svgEl, values, color = '#5ac8fa') {
  if (!svgEl) return;
  const nums = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (nums.length < 2) {
    svgEl.innerHTML = `<line x1="0" y1="12" x2="100%" y2="12" stroke="rgba(255,255,255,0.12)" stroke-dasharray="2 3" stroke-width="1"/>`;
    return;
  }
  const vb = svgEl.viewBox.baseVal;
  const w = vb.width || 100;
  const h = vb.height || 22;
  const pad = 2;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = nums.map((v, i) => {
    const x = (i / (nums.length - 1)) * w;
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const line = pts.map(([x, y]) => `${x},${y}`).join(' ');
  const area = `0,${h} ${line} ${w},${h}`;
  const [lx, ly] = pts[pts.length - 1];
  const gid = `sg_${svgEl.id}`;
  svgEl.innerHTML = `
    <defs>
      <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <polygon points="${area}" fill="url(#${gid})"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${lx}" cy="${ly}" r="2.2" fill="${color}"/>
  `;
}

// ---------- Virtualized Grand Rapids Skyline ----------
const skyline = new VirtualSkyline($('#skylineCanvas'), (camId) => {
  openCameraModal(camId);
});

// ---------- Interactive Leaflet Map ----------
const map = L.map('map', {
  center: GR_CENTER,
  zoom: 11,
  zoomControl: true,
  preferCanvas: true,
});

L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
  className: 'dark-basemap',
}).addTo(map);

const cameraLayer = L.layerGroup().addTo(map);
const aircraftLayer = L.layerGroup().addTo(map);
const outageLayer = L.layerGroup().addTo(map);
const busLayer = L.layerGroup(); // toggled on demand
const seismicLayer = L.layerGroup().addTo(map);

function setLayerVisible(key, visible) {
  state.layersVisible[key] = visible;
  const chip = $(`.layer-toggles .chip[data-layer="${key}"]`);
  if (chip) chip.classList.toggle('active', visible);
  if (key === 'buses') $('#btnToggleBusLayer').classList.toggle('active', visible);
  if (key === 'cameras') visible ? cameraLayer.addTo(map) : map.removeLayer(cameraLayer);
  if (key === 'aircraft') visible ? aircraftLayer.addTo(map) : map.removeLayer(aircraftLayer);
  if (key === 'outages') visible ? outageLayer.addTo(map) : map.removeLayer(outageLayer);
  if (key === 'buses') visible ? busLayer.addTo(map) : map.removeLayer(busLayer);
  if (key === 'seismic') visible ? seismicLayer.addTo(map) : map.removeLayer(seismicLayer);
  if (key === 'radar') {
    if (visible) renderRadarFrame();
    else if (state.radar.layer) { map.removeLayer(state.radar.layer); state.radar.layer = null; }
  }
}

$$('.layer-toggles .chip[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.layer;
    const next = !state.layersVisible[key];
    setLayerVisible(key, next);
    trackEvent('layer_toggle', key, next ? 'on' : 'off');
  });
});

$('#btnToggleBusLayer').addEventListener('click', () => {
  const next = !state.layersVisible.buses;
  setLayerVisible('buses', next);
  trackEvent('layer_toggle', 'buses', next ? 'on' : 'off');
});

// ---------- Radar (RainViewer) ----------
function renderRadarFrame() {
  if (!state.layersVisible.radar || !state.radar.frames.length) return;
  const f = state.radar.frames[state.radar.idx];
  if (!f) return;
  const url = `${state.radar.host}${f.path}/256/{z}/{x}/{y}/6/1_1.png`;
  const next = L.tileLayer(url, { opacity: 0.52, zIndex: 250, maxNativeZoom: 7, maxZoom: 18 });
  next.addTo(map);
  if (state.radar.layer) map.removeLayer(state.radar.layer);
  state.radar.layer = next;
  $('#radarTime').textContent = `Radar: ${fmtClockEst(f.time)}`;
}

$('#btnRadarPlay').addEventListener('click', () => {
  const btn = $('#btnRadarPlay');
  state.radar.playing = !state.radar.playing;
  btn.classList.toggle('active', state.radar.playing);
  btn.textContent = state.radar.playing ? '⏸ Loop' : '▶ Loop';
  if (state.radar.playing) trackEvent('radar_loop', 'play');
  clearInterval(state.radar.timer);
  if (state.radar.playing) {
    state.radar.timer = setInterval(() => {
      if (!state.radar.frames.length) return;
      state.radar.idx = (state.radar.idx + 1) % state.radar.frames.length;
      renderRadarFrame();
    }, 850);
  }
});

async function loadRadar() {
  const data = await fetch('/api/radar').then((r) => r.json());
  state.radar.host = data.host;
  state.radar.frames = data.frames || [];
  state.radar.idx = Math.max(0, state.radar.frames.length - 4);
  renderRadarFrame();
}

// ---------- Cameras & Honest Frame Freshness ----------
function formatCamBadge(camId) {
  const meta = state.camFreshness[String(camId)];
  if (!meta?.changedAt) return { text: 'Snapshot', stale: false };
  const ageSec = Math.max(0, Math.floor(Date.now() / 1000) - meta.changedAt);
  const timeStr = fmtClockEst(meta.changedAt);
  if (ageSec >= 900) {
    return { text: `Stale ${Math.floor(ageSec / 60)}m`, stale: true };
  }
  const ageTxt = ageSec < 60 ? 'just now' : `${Math.floor(ageSec / 60)}m ago`;
  return { text: `${timeStr} · ${ageTxt}`, stale: false };
}

function updateCamTimestampBadges() {
  $$('.cam-tile[data-cam-id], .cam-tile[data-sky-id]').forEach((tile) => {
    const id = tile.dataset.camId || tile.dataset.skyId;
    const badge = tile.querySelector('.cam-ts-badge');
    if (!badge || !id) return;
    const info = formatCamBadge(id);
    badge.textContent = info.text;
    badge.classList.toggle('stale', info.stale);
  });
}

async function syncCameraFreshness() {
  try {
    const data = await fetch('/api/camera-freshness').then((r) => r.json());
    state.camFreshness = data.frames || {};
    updateCamTimestampBadges();
    $('#camSyncTs').textContent = `CHECKED ${fmtClockEst(Date.now()).toUpperCase()}`;
  } catch (_) {}
}

function applyCameraFilter() {
  const q = state.camSearch.trim().toLowerCase();
  state.filteredCameras = state.cameras.filter((c) => {
    if (state.camFilter === 'skyline' && !c.skyline) return false;
    if (['US-131', 'I-196', 'I-96', 'M-6'].includes(state.camFilter) && c.route !== state.camFilter) return false;
    if (q && !`${c.title} ${c.route} ${c.location}`.toLowerCase().includes(q)) return false;
    return true;
  });
  renderCameraGrid();
}

function renderCameraGrid() {
  const grid = $('#camGrid');
  const shown = state.filteredCameras.slice(0, 12);
  if (!shown.length) {
    grid.innerHTML = `<p class="muted-empty">No cameras match that filter.</p>`;
    return;
  }
  const ts = Date.now();
  grid.innerHTML = shown
    .map((c) => {
      const info = formatCamBadge(c.id);
      return `
        <div class="cam-tile" data-cam-id="${c.id}" title="${escapeHtml(c.title)}">
          <img src="/api/camera-image/${c.id}?t=${ts}" loading="lazy" alt="${escapeHtml(c.title)}" />
          <span class="cam-ts-badge ${info.stale ? 'stale' : ''}">${escapeHtml(info.text)}</span>
          <div class="cam-overlay">
            <span class="cam-title">${escapeHtml(c.title)}</span>
            <span class="cam-dist tabular">${c.distMi} mi</span>
          </div>
        </div>`;
    })
    .join('');

  grid.querySelectorAll('.cam-tile').forEach((el) => {
    el.addEventListener('click', () => openCameraModal(Number(el.dataset.camId)));
  });
  setTimeout(syncCameraFreshness, 1200);
}

function refreshVisibleCameraImages() {
  const ts = Date.now();
  $$('#camGrid .cam-tile img').forEach((img) => {
    const base = img.src.split('?')[0];
    const tmp = new Image();
    tmp.onload = () => { img.src = tmp.src; };
    tmp.src = `${base}?t=${ts}`;
  });
  setTimeout(syncCameraFreshness, 1400);
}

function renderCameraMarkers() {
  cameraLayer.clearLayers();
  for (const c of state.cameras) {
    const marker = L.circleMarker([c.lat, c.lon], {
      radius: c.skyline ? 6 : 4.5,
      color: c.skyline ? '#5ac8fa' : '#0a84ff',
      weight: 1.5,
      fillColor: c.skyline ? '#5ac8fa' : '#0a84ff',
      fillOpacity: c.skyline ? 0.85 : 0.55,
    });
    marker.bindTooltip(`${c.title} (${c.distMi} mi)`, { direction: 'top' });
    marker.on('click', () => openCameraModal(c.id));
    marker.addTo(cameraLayer);
  }
}

async function loadCameras() {
  const data = await fetch('/api/cameras').then((r) => r.json());
  state.cameras = data.cameras || [];
  $('#mapCamCount').textContent = state.cameras.length;
  $('#totalCamCount').textContent = state.cameras.length;
  skyline.update({ cameras: state.cameras });
  renderCameraMarkers();
  applyCameraFilter();
}

$$('#camFilters .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('#camFilters .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.camFilter = btn.dataset.filter;
    trackEvent('camera_filter', state.camFilter);
    applyCameraFilter();
  });
});
$('#camSearch').addEventListener('input', (e) => {
  state.camSearch = e.target.value;
  applyCameraFilter();
});

// ---------- Camera Lightbox Modal ----------
function openCameraModal(camId) {
  const cam = state.cameras.find((c) => c.id === camId);
  if (!cam) return;
  state.modalCamId = camId;
  trackEvent('camera_open', cam.title, String(cam.id));
  $('#modalCamTitle').textContent = cam.title;
  $('#modalCamMeta').textContent = `MDOT CAM #${cam.id} · ${cam.distMi} MI FROM DOWNTOWN · ${cam.direction || 'SNAPSHOT FEED'}`;

  const updateImg = async () => {
    try {
      const res = await fetch(`/api/camera-image/${cam.id}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const changedAt = Number(res.headers.get('x-frame-changed-at') || 0);
      const checkedAt = Number(res.headers.get('x-frame-checked-at') || 0);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const prev = $('#modalCamImg').dataset.blobUrl;
      $('#modalCamImg').src = url;
      $('#modalCamImg').dataset.blobUrl = url;
      if (prev) URL.revokeObjectURL(prev);
      if (changedAt) {
        state.camFreshness[String(cam.id)] = { changedAt, checkedAt };
        $('#modalStamp').textContent = `FRAME ${fmtClockEst(changedAt)} (${relTime(changedAt)}) · CHECKED ${fmtClockEst(checkedAt)}`;
      } else {
        $('#modalStamp').textContent = `CHECKED ${fmtClockEst(Date.now())}`;
      }
    } catch (_) {}
  };

  updateImg();
  clearInterval(state.modalTimer);
  state.modalTimer = setInterval(updateImg, 5000);
  $('#camModal').classList.remove('hidden');
}

function closeCameraModal() {
  $('#camModal').classList.add('hidden');
  clearInterval(state.modalTimer);
  state.modalCamId = null;
}

function stepModalCam(delta) {
  const list = state.filteredCameras.length ? state.filteredCameras : state.cameras;
  const idx = list.findIndex((c) => c.id === state.modalCamId);
  if (idx < 0) return;
  const next = list[(idx + delta + list.length) % list.length];
  openCameraModal(next.id);
}

$('#btnCloseModal').addEventListener('click', closeCameraModal);
$('#camModalBackdrop').addEventListener('click', closeCameraModal);
$('#btnPrevCam').addEventListener('click', () => stepModalCam(-1));
$('#btnNextCam').addEventListener('click', () => stepModalCam(1));

// ---------- 6-Cam Skyline Smoke Scan Modal ----------
function renderSkylineMosaic() {
  const skylineCams = state.cameras.filter((c) => c.skyline).slice(0, 6);
  const ts = Date.now();
  $('#skylineMosaic').innerHTML = skylineCams
    .map((c) => {
      const info = formatCamBadge(c.id);
      return `
        <div class="cam-tile" data-sky-id="${c.id}">
          <img src="/api/camera-image/${c.id}?t=${ts}" alt="${escapeHtml(c.title)}" />
          <span class="cam-ts-badge ${info.stale ? 'stale' : ''}">${escapeHtml(info.text)}</span>
          <div class="cam-overlay">
            <span class="cam-title">${escapeHtml(c.title)}</span>
            <span class="cam-dist tabular">${c.distMi} mi</span>
          </div>
        </div>`;
    })
    .join('');
  $$('#skylineMosaic .cam-tile').forEach((el) => {
    el.addEventListener('click', () => {
      closeSkylineModal();
      openCameraModal(Number(el.dataset.skyId));
    });
  });
  setTimeout(syncCameraFreshness, 1200);
}

function openSkylineModal() {
  trackEvent('skyline_scan', '6-cam');
  renderSkylineMosaic();
  clearInterval(state.skylineTimer);
  state.skylineTimer = setInterval(() => {
    const ts = Date.now();
    $$('#skylineMosaic img').forEach((img) => {
      const base = img.src.split('?')[0];
      const tmp = new Image();
      tmp.onload = () => { img.src = tmp.src; };
      tmp.src = `${base}?t=${ts}`;
    });
    setTimeout(syncCameraFreshness, 1200);
  }, 8000);
  $('#skylineModal').classList.remove('hidden');
}

function closeSkylineModal() {
  $('#skylineModal').classList.add('hidden');
  clearInterval(state.skylineTimer);
}

$('#btnSkylineWall').addEventListener('click', openSkylineModal);
$('#btnBoomSkyline').addEventListener('click', openSkylineModal);
$('#btnSkylineRefresh').addEventListener('click', renderSkylineMosaic);
$('#btnCloseSkyline').addEventListener('click', closeSkylineModal);
$('#skylineModalBackdrop').addEventListener('click', closeSkylineModal);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeCameraModal();
    closeSkylineModal();
    closeDiaryModal();
    closeFeedbackModal();
  }
  if (state.modalCamId != null && e.key === 'ArrowRight') stepModalCam(1);
  if (state.modalCamId != null && e.key === 'ArrowLeft') stepModalCam(-1);
});

// ---------- Telemetry (Weather, METAR, Lake MI, Astronomy, Frost, AQI, River, Kp) ----------
async function loadTelemetry() {
  const data = await fetch('/api/telemetry').then((r) => r.json());
  state.telemetry = data;
  skyline.update({ telemetry: data });

  const { weather, metar, lakeMichigan, astronomy, sparklines, frostQuake, alerts, airQuality, river, spaceWeather } = data;
  const syncLabel = fmtClockEst(data.updatedAt);

  // Skyline HUD
  if (astronomy) {
    $('#skyPhaseLabel').textContent = `${astronomy.skyPhase} · Sun ${astronomy.solarElevationDeg}°`;
    $('#skySunSummary').textContent = `Sunrise ${fmtIsoLocalTime(astronomy.sunrise)} · Sunset ${fmtIsoLocalTime(astronomy.sunset)}`;
    $('#astroPhase').textContent = `${astronomy.skyPhase} (${astronomy.solarElevationDeg}°)`;
    $('#astroSunrise').textContent = fmtIsoLocalTime(astronomy.sunrise);
    $('#astroSunset').textContent = `Sunset ${fmtIsoLocalTime(astronomy.sunset)}`;
    $('#astroDaylight').textContent = astronomy.daylightHrs != null ? `${astronomy.daylightHrs.toFixed(1)} hrs` : '—';
    $('#astroElev').textContent = `Sun ${astronomy.solarElevationDeg}°`;
    $('#astroMoon').textContent = astronomy.moonPhaseName || '—';
    $('#astroMoonSub').textContent = `${astronomy.moonIllumPct ?? 0}% lit · Day ${astronomy.moonAgeDays ?? '—'}`;
  }
  if (metar) {
    const flt = $('#skyFltCat');
    flt.textContent = `KGRR ${metar.fltCat}`;
    flt.className = `status-pill ${metar.fltCat === 'VFR' ? 'ok' : metar.fltCat === 'MVFR' ? 'warn' : 'danger'}`;
    const ceilStr = metar.ceilingFt != null ? `Ceiling ${metar.ceilingFt.toLocaleString()} ft` : 'Sky Clear';
    $('#skyMetarSummary').textContent = `${ceilStr} · ${metar.altimInHg ? metar.altimInHg + ' inHg' : ''} (${metar.presTrendLabel})`;
  }
  $('#skyUpdatedAt').textContent = `Obs ${fmtClockEst(metar?.obsTime || weather?.observedAt)}`;

  // Alerts strip
  const strip = $('#alertStrip');
  if (alerts?.length) {
    strip.classList.remove('hidden');
    strip.innerHTML = `<strong>⚠ NWS Alert:</strong> ${alerts.map((a) => escapeHtml(a.headline || a.event)).join(' · ')}`;
  } else {
    strip.classList.add('hidden');
  }

  // Frost Quake
  if (frostQuake) {
    const badge = $('#frostBadge');
    badge.textContent = `${frostQuake.level} Risk`;
    badge.className = `status-pill ${frostQuake.score >= 70 ? 'danger' : frostQuake.score >= 45 ? 'warn' : 'ok'}`;
    $('#frostScore').textContent = `${frostQuake.score} / 100`;
    $('#frostBar').style.width = `${frostQuake.score}%`;
    $('#frostSummary').textContent = frostQuake.factors?.length
      ? `${frostQuake.factors.join(' · ')}. ${frostQuake.summary}`
      : frostQuake.summary;
    $('#statTempDrop').textContent = `-${frostQuake.dropF}°F`;
    $('#statSoilTemp').textContent =
      frostQuake.soil0F != null ? `${frostQuake.soil0F}°/${frostQuake.soil6F ?? '--'}°` : '—';
    $('#statSoilMoist').textContent = frostQuake.soilMoisturePct != null ? `${frostQuake.soilMoisturePct}%` : '—';
  }

  // Weather & METAR
  if (weather) {
    $('#wxTemp').textContent = weather.tempF != null ? `${Math.round(weather.tempF)}°` : '--°';
    $('#wxDesc').textContent = weather.description || 'Live Conditions';
    const dir = degToCompass(weather.windDirDeg);
    const gust = weather.windGustMph ? ` (g${Math.round(weather.windGustMph)})` : '';
    $('#wxFeels').textContent = `Feels ${weather.feelsLikeF != null ? Math.round(weather.feelsLikeF) + '°' : '--'} · ${dir} ${weather.windMph ?? '--'} mph${gust}`;
    $('#wxHum').textContent = weather.humidityPct != null ? `${weather.humidityPct}%` : '—';
  }
  if (metar) {
    const arrow = metar.presTrendLabel === 'Rising' ? '↑' : metar.presTrendLabel === 'Falling' ? '↓' : '→';
    $('#wxAltim').textContent = metar.altimInHg ? `${metar.altimInHg}" ${arrow}` : (weather?.pressureHpa ? `${weather.pressureHpa} hPa` : '—');
    const ceil = metar.ceilingFt != null ? `${(metar.ceilingFt / 1000).toFixed(1)}k ft` : 'CLR';
    const vis = metar.visibMi != null ? `${metar.visibMi}mi` : (weather?.visibilityMi ? `${weather.visibilityMi}mi` : '—');
    $('#wxCeiling').textContent = `${ceil} · ${vis}`;
    $('#metarRaw').textContent = metar.rawOb || 'METAR KGRR unavailable';
    $('#metarRaw').title = metar.rawOb || '';
  } else if (weather) {
    $('#wxAltim').textContent = weather.pressureHpa ? `${weather.pressureHpa} hPa` : '—';
    $('#wxCeiling').textContent = weather.visibilityMi ? `${weather.visibilityMi} mi` : '—';
  }
  $('#tsWeather').innerHTML = `<span>KGRR obs ${fmtClockEst(metar?.obsTime || weather?.observedAt)}</span><span>Synced ${syncLabel}</span>`;

  // 24h Sparklines (instant Open-Meteo 24h series)
  if (sparklines?.temp24h?.length) {
    drawSparkline($('#sparkTemp'), sparklines.temp24h, '#5ac8fa');
  }
  if (sparklines?.pressure24h?.length) {
    drawSparkline($('#sparkPressure'), sparklines.pressure24h, '#bf5af2');
  }

  // Air Quality / Smoke
  if (airQuality) {
    const sb = $('#smokeBadge');
    if (airQuality.smokeFlag) {
      sb.textContent = 'Smoke Elevated';
      sb.className = 'status-pill danger';
    } else if ((airQuality.usAqi ?? 0) > 50) {
      sb.textContent = `Moderate · AQI ${airQuality.usAqi}`;
      sb.className = 'status-pill warn';
    } else {
      sb.textContent = `Clear · AQI ${airQuality.usAqi ?? '—'}`;
      sb.className = 'status-pill ok';
    }
    $('#aqiVal').textContent = `US AQI ${airQuality.usAqi ?? '—'}`;
    $('#aqPm25').textContent = airQuality.pm25 != null ? `${airQuality.pm25}` : '—';
    $('#aqPm10').textContent = airQuality.pm10 != null ? `${airQuality.pm10}` : '—';
    $('#aqCo').textContent = airQuality.co != null ? `${Math.round(airQuality.co)}` : '—';
    $('#aqO3').textContent = airQuality.ozone != null ? `${Math.round(airQuality.ozone)}` : '—';
  }

  // Lake Michigan Lake-Effect Engine
  if (lakeMichigan) {
    const lb = $('#lakeBadge');
    lb.textContent = `Lake-Effect: ${lakeMichigan.lakeEffectLevel}`;
    lb.className = `status-pill ${
      lakeMichigan.lakeEffectLevel === 'Active' ? 'danger' :
      lakeMichigan.lakeEffectLevel === 'Watch' ? 'warn' : 'ok'
    }`;
    $('#lakeWater').textContent = lakeMichigan.waterTempF != null ? `${lakeMichigan.waterTempF.toFixed(1)}°F` : '—';
    $('#lakeDelta').textContent = lakeMichigan.deltaTF != null ? `+${lakeMichigan.deltaTF.toFixed(1)}°F` : '—';
    const ldir = degToCompass(lakeMichigan.lakeWindDir);
    $('#lakeWind').textContent = lakeMichigan.lakeWindMph != null
      ? `${ldir} ${Math.round(lakeMichigan.lakeWindMph)} mph`
      : '—';
    $('#lakeSummary').textContent = lakeMichigan.summary || '';
    $('#tsLake').innerHTML = `<span>NDBC obs ${fmtClockEst(lakeMichigan.observedAt)}</span><span>Synced ${syncLabel}</span>`;
  }

  // River
  if (river) {
    $('#riverStage').textContent = river.gageFt != null ? `${river.gageFt.toFixed(2)} ft` : '—';
    $('#riverFlow').textContent = `Flow: ${river.flowCfs != null ? river.flowCfs.toLocaleString() + ' cfs' : '—'} · Flood: ${river.floodStageFt} ft`;
  }

  // Space Weather
  if (spaceWeather) {
    $('#kpVal').textContent = `Kp ${spaceWeather.kp.toFixed(1)}`;
    $('#kpDesc').textContent = spaceWeather.auroraMI;
  }

  updateBoomBanner();
}

// ---------- Consumers Energy Outages (Kent County) ----------
async function loadOutages() {
  const data = await fetch('/api/outages').then((r) => r.json());
  state.outages = data;
  $('#mapOutageCount').textContent = data.activeJobs ?? 0;
  $('#gridCustOut').textContent = (data.customersOut ?? 0).toLocaleString();
  $('#gridJobs').textContent = data.activeJobs ?? 0;
  let uptime = '100%';
  if (data.totalCustomers > 0 && (data.customersOut ?? 0) > 0) {
    const raw = 100 - (data.customersOut / data.totalCustomers) * 100;
    uptime = Math.min(99.99, Math.floor(raw * 100) / 100).toFixed(2) + '%';
  }
  $('#gridUptime').textContent = uptime;

  const gb = $('#gridBadge');
  if ((data.customersOut ?? 0) >= 500) {
    gb.textContent = `${data.customersOut.toLocaleString()} Out`;
    gb.className = 'status-pill danger';
  } else if ((data.customersOut ?? 0) > 0) {
    gb.textContent = `${data.customersOut} Out · ${data.activeJobs} Jobs`;
    gb.className = 'status-pill warn';
  } else {
    gb.textContent = 'Grid Normal';
    gb.className = 'status-pill ok';
  }

  // Plot outage centroids on Leaflet map
  outageLayer.clearLayers();
  for (const job of data.jobs || []) {
    if (job.lat == null || job.lon == null) continue;
    L.circleMarker([job.lat, job.lon], {
      radius: Math.max(6, Math.min(18, 5 + Math.sqrt(job.customers || 1))),
      color: '#ff9f0a',
      weight: 2,
      fillColor: '#ff453a',
      fillOpacity: 0.42,
    })
      .bindPopup(
        `<strong>⚡ Consumers Outage (${job.customers} cust.)</strong><br/>` +
        `Cause: ${escapeHtml(job.cause)}<br/>` +
        `Started: ${job.outageTimeMs ? `${fmtClockEst(job.outageTimeMs)} (${relTime(job.outageTimeMs)})` : '—'}<br/>` +
        `Crew: ${job.crewAssigned ? 'Assigned' : 'Pending'}${job.etrMs ? ` · ETR ${fmtClockEst(job.etrMs)}` : ''}`
      )
      .addTo(outageLayer);
  }

  const list = $('#outageList');
  if (!data.jobs?.length) {
    list.innerHTML = `<p class="muted-empty">Zero active Consumers Energy outages in Kent County.</p>`;
  } else {
    list.innerHTML = data.jobs
      .slice(0, 4)
      .map(
        (j) => `
        <div class="feed-row ${j.customers >= 50 ? 'highlight-mil' : 'highlight-low'}" ${j.lat != null ? `data-lat="${j.lat}" data-lon="${j.lon}"` : ''}>
          <div>
            <div class="title">⚡ ${j.customers} cust · ${escapeHtml(j.cause)}</div>
            <div class="meta">${j.crewAssigned ? 'Crew assigned' : 'Awaiting crew'}${j.etrMs ? ` · ETR ${fmtClockEst(j.etrMs)}` : ''}</div>
          </div>
          <div class="right tabular">${j.outageTimeMs ? relTime(j.outageTimeMs) : '—'}</div>
        </div>`
      )
      .join('');
    list.querySelectorAll('.feed-row[data-lat]').forEach((row) => {
      row.addEventListener('click', () => {
        map.flyTo([Number(row.dataset.lat), Number(row.dataset.lon)], 13, { duration: 0.8 });
      });
    });
  }

  const riverTs = state.telemetry?.river?.observedAt ? `USGS ${fmtClockEst(state.telemetry.river.observedAt)}` : '';
  $('#tsGrid').innerHTML = `<span>CE Grid ${fmtClockEst(data.updatedAt)}</span><span>${riverTs}</span>`;
  updateBoomBanner();
}

// ---------- The Rapid Live Bus Fleet ----------
function makeBusIcon(b) {
  return L.divIcon({
    className: 'bus-icon',
    html: `<div style="background:${escapeHtml(b.color)};color:#fff;border:1px solid rgba(255,255,255,0.65);border-radius:999px;padding:1px 5px;font-size:9px;font-weight:700;line-height:1.2;box-shadow:0 1px 6px rgba(0,0,0,0.85);white-space:nowrap;">${escapeHtml(b.routeAbbr || 'R')}</div>`,
    iconSize: [24, 15],
    iconAnchor: [12, 8],
  });
}

async function loadTransit() {
  const data = await fetch('/api/transit').then((r) => r.json());
  state.transit = data;
  $('#mapBusCount').textContent = data.busCount ?? 0;
  $('#rapidBuses').textContent = data.busCount ?? 0;
  $('#rapidRoutes').textContent = data.routeCount ?? 0;
  $('#rapidOnTime').textContent = `${data.onTimePct ?? 100}%`;
  $('#tsRapid').innerHTML = `<span>The Rapid ${fmtClockEst(data.updatedAt)}</span><span>${data.lateCount ?? 0} delayed</span>`;

  busLayer.clearLayers();
  for (const b of data.buses || []) {
    L.marker([b.lat, b.lon], { icon: makeBusIcon(b) })
      .bindPopup(
        `<strong>Route ${escapeHtml(b.routeAbbr)} · ${escapeHtml(b.routeName)}</strong><br/>` +
        `To: ${escapeHtml(b.destination || b.direction)}<br/>` +
        `Speed: ${b.speedMph} mph · Status: ${escapeHtml(b.opStatus)}<br/>` +
        `Last Stop: ${escapeHtml(b.lastStop || '—')}<br/>` +
        `GPS: ${b.updatedAtMs ? `${fmtClockEst(b.updatedAtMs)} (${relTime(b.updatedAtMs)})` : '—'}`
      )
      .addTo(busLayer);
  }
}

// ---------- Airspace ----------
function makePlaneIcon(ac) {
  const color = ac.isEmergency || ac.isMil ? '#ff453a' : ac.isHeli ? '#bf5af2' : ac.isLow ? '#ff9f0a' : '#e5e7eb';
  const glyph = ac.isHeli ? '✦' : '▲';
  return L.divIcon({
    className: 'plane-icon',
    html: `<div style="transform:rotate(${Math.round(ac.track || 0)}deg);color:${color};font-size:14px;line-height:1;text-shadow:0 0 8px rgba(0,0,0,0.9);">${glyph}</div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

async function loadAirspace() {
  const data = await fetch('/api/airspace').then((r) => r.json());
  state.airspace = data;
  skyline.update({ airspace: data });

  $('#mapAcCount').textContent = data.count;
  $('#statAcTotal').textContent = data.count;
  $('#statAcLow').textContent = data.lowFlyers;
  $('#statAcHeli').textContent = data.helicopters;
  $('#statAcMil').textContent = data.nearbyMil?.length ?? 0;
  $('#tsAirspace').innerHTML = `<span>ADS-B.lol ${fmtClockEst(data.updatedAt)}</span><span>12s poll</span>`;

  const badge = $('#airBadge');
  if (data.emergencies > 0 || data.militaryLocal > 0) {
    badge.textContent = data.emergencies > 0 ? 'Squawk Alert' : `${data.militaryLocal} Mil Local`;
    badge.className = 'status-pill danger';
  } else if (data.lowFlyers > 0 || data.helicopters > 0) {
    badge.textContent = `${data.lowFlyers} Low · ${data.helicopters} Heli`;
    badge.className = 'status-pill warn';
  } else {
    badge.textContent = 'Normal Traffic';
    badge.className = 'status-pill ok';
  }

  aircraftLayer.clearLayers();
  for (const ac of data.aircraft || []) {
    const m = L.marker([ac.lat, ac.lon], { icon: makePlaneIcon(ac) });
    m.bindPopup(
      `<strong>${escapeHtml(ac.flight)}</strong> ${ac.type ? `(${escapeHtml(ac.type)})` : ''}<br/>` +
      `Alt: ${ac.altFt != null ? ac.altFt.toLocaleString() + ' ft' : '—'} · Speed: ${ac.speedKt ?? '—'} kt<br/>` +
      `Dist from GR: ${ac.distMi} mi${ac.squawk ? ` · Squawk ${escapeHtml(ac.squawk)}` : ''}` +
      `${ac.isMil ? '<br/><b style="color:#ff453a">MILITARY</b>' : ''}`
    );
    m.addTo(aircraftLayer);
  }

  const sorted = [...(data.aircraft || [])].sort((a, b) => {
    const score = (x) => (x.isEmergency ? 0 : x.isMil ? 1 : x.isHeli ? 2 : x.isLow ? 3 : 4);
    if (score(a) !== score(b)) return score(a) - score(b);
    return a.distMi - b.distMi;
  });

  const list = $('#aircraftList');
  if (!sorted.length) {
    list.innerHTML = `<p class="muted-empty">No transponders currently within 40 nm of GR.</p>`;
  } else {
    list.innerHTML = sorted
      .slice(0, 12)
      .map((ac) => {
        const cls = ac.isMil || ac.isEmergency ? 'highlight-mil' : ac.isLow || ac.isHeli ? 'highlight-low' : '';
        const tags = [ac.isMil ? 'MIL' : '', ac.isHeli ? 'HELI' : '', ac.isLow ? 'LOW' : '', ac.type || ''].filter(Boolean).join(' · ');
        return `
          <div class="feed-row ${cls}" data-lat="${ac.lat}" data-lon="${ac.lon}">
            <div>
              <div class="title">${escapeHtml(ac.flight)}</div>
              <div class="meta">${escapeHtml(tags || 'Aircraft')} · ${ac.distMi} mi</div>
            </div>
            <div class="right tabular">
              <div>${ac.altFt != null ? ac.altFt.toLocaleString() + ' ft' : 'GND'}</div>
              <div>${ac.speedKt ?? '—'} kt</div>
            </div>
          </div>`;
      })
      .join('');
    list.querySelectorAll('.feed-row').forEach((row) => {
      row.addEventListener('click', () => {
        const flight = row.querySelector('.title')?.textContent?.trim() || '';
        trackEvent('aircraft_focus', flight);
        map.flyTo([Number(row.dataset.lat), Number(row.dataset.lon)], 12, { duration: 0.8 });
      });
    });
  }

  updateBoomBanner();
}

// ---------- Seismic ----------
async function loadSeismic() {
  const data = await fetch('/api/seismic').then((r) => r.json());
  state.seismic = data;
  $('#quakeCount').textContent = `${data.local24hCount} in 24h · ${data.regionalCount30d} / 30d`;
  $('#tsSeismic').innerHTML = `<span>USGS FDSN ${fmtClockEst(data.updatedAt)}</span><span>Soil via Open-Meteo</span>`;

  seismicLayer.clearLayers();
  for (const q of data.events || []) {
    if (q.distMi > 350) continue;
    L.circleMarker([q.lat, q.lon], {
      radius: Math.max(6, (q.mag || 1) * 4),
      color: '#ff9f0a',
      weight: 2,
      fillColor: '#ff453a',
      fillOpacity: 0.35,
    })
      .bindPopup(`<strong>M${q.mag ?? '?'} ${escapeHtml(q.type)}</strong><br/>${escapeHtml(q.place)}<br/>${q.distMi} mi from GR · ${relTime(q.time)}`)
      .addTo(seismicLayer);
  }

  const list = $('#quakeList');
  if (!data.events?.length) {
    list.innerHTML = `<p class="muted-empty">No USGS seismic events within 450 km in the last 30 days.</p>`;
  } else {
    list.innerHTML = data.events
      .slice(0, 6)
      .map(
        (q) => `
        <a class="feed-row" href="${escapeHtml(q.url || '#')}" target="_blank" rel="noopener">
          <div>
            <div class="title">M${q.mag != null ? q.mag.toFixed(1) : '?'} · ${escapeHtml(q.place)}</div>
            <div class="meta">${escapeHtml(q.type)} · ${q.distMi} mi away · depth ${q.depthKm} km</div>
          </div>
          <div class="right tabular">${relTime(q.time)}</div>
        </a>`
      )
      .join('');
  }

  updateBoomBanner();
}

// ---------- News ----------
function renderNews() {
  const grid = $('#newsGrid');
  const items = (state.news?.items || []).filter((i) => state.newsFilter === 'all' || i.isIncident);
  if (!items.length) {
    grid.innerHTML = `<p class="muted-empty">No matching headlines right now.</p>`;
    return;
  }
  grid.innerHTML = items
    .slice(0, 12)
    .map(
      (i) => `
      <a class="news-item ${i.isIncident ? 'incident' : ''}" href="${escapeHtml(i.link)}" target="_blank" rel="noopener">
        <div class="news-top">
          <span class="news-src">${escapeHtml(i.source)}${i.isIncident ? ' · INCIDENT' : ''}</span>
          <span class="tabular">${relTime(i.ts)}</span>
        </div>
        <h3>${escapeHtml(i.title)}</h3>
        ${i.desc ? `<p>${escapeHtml(i.desc)}</p>` : ''}
      </a>`
    )
    .join('');
}

async function loadNews() {
  const data = await fetch('/api/news').then((r) => r.json());
  state.news = data;
  $('#incidentBadge').textContent = data.incidentCount ?? 0;
  $('#tsNews').textContent = `SYNCED ${fmtClockEst(data.updatedAt).toUpperCase()}`;
  renderNews();
  updateBoomBanner();
}

$$('.news-section .chip[data-news]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.news-section .chip[data-news]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.newsFilter = btn.dataset.news;
    trackEvent('news_filter', state.newsFilter);
    renderNews();
  });
});

// ---------- Boom Check Diagnostic (5 Signals including Power Grid) ----------
function updateBoomBanner() {
  const fq = state.telemetry?.frostQuake;
  const aq = state.telemetry?.airQuality;
  const air = state.airspace;
  const seis = state.seismic;
  const out = state.outages;

  const causes = [];
  if (fq && fq.score >= 45) causes.push(`Frost Quake risk (${fq.level} · ${fq.score}/100)`);
  if (seis && seis.local24hCount > 0) causes.push(`${seis.local24hCount} USGS seismic event(s) in 24h`);
  if (out && out.customersOut > 0) causes.push(`${out.customersOut.toLocaleString()} Kent power outages (${out.activeJobs} jobs)`);
  if (air && (air.militaryLocal > 0 || air.lowFlyers > 0)) causes.push(`${air.militaryLocal} mil / ${air.lowFlyers} low aircraft`);
  if (aq?.smokeFlag) causes.push(`Elevated smoke / PM2.5 (${aq.pm25})`);

  $('#boomVerdict').textContent = causes.length
    ? `Active signals: ${causes.join(' • ')}`
    : 'No active USGS quake, smoke plume, power surge, or military aircraft directly overhead — check Skyline Scan & r/grandrapids.';

  $('#boomGrid').innerHTML = `
    <div class="boom-pill">
      <span class="k">Frost Quake</span>
      <strong>${fq ? `${fq.level} (${fq.score}/100)` : '—'}</strong>
      <span class="sub">${fq ? `${fq.dropF}°F drop · Soil ${fq.soil0F ?? '--'}°F` : ''}</span>
    </div>
    <div class="boom-pill">
      <span class="k">USGS Seismic (24h)</span>
      <strong>${seis ? `${seis.local24hCount} Local Event(s)` : '—'}</strong>
      <span class="sub">${seis?.events?.[0] ? `Latest: M${seis.events[0].mag} (${seis.events[0].distMi} mi)` : 'Network quiet'}</span>
    </div>
    <div class="boom-pill">
      <span class="k">Kent Power Grid</span>
      <strong>${out ? `${out.customersOut.toLocaleString()} Cust Out` : '—'}</strong>
      <span class="sub">${out?.jobs?.[0] ? `${out.activeJobs} jobs · ${escapeHtml(out.jobs[0].cause)}` : 'Consumers grid nominal'}</span>
    </div>
    <div class="boom-pill">
      <span class="k">Airspace Overhead</span>
      <strong>${air ? `${air.lowFlyers} Low · ${air.militaryLocal} Mil` : '—'}</strong>
      <span class="sub">${air ? `${air.count} aircraft (40 nm) · ${air.helicopters} helis` : ''}</span>
    </div>
    <div class="boom-pill">
      <span class="k">Smoke &amp; AQI</span>
      <strong>${aq ? (aq.smokeFlag ? 'Elevated Smoke' : `Clear (AQI ${aq.usAqi})`) : '—'}</strong>
      <span class="sub">${aq ? `PM2.5: ${aq.pm25} · CO: ${Math.round(aq.co)} µg/m³` : ''}</span>
    </div>
  `;
}

$('#btnBoomCheck').addEventListener('click', () => {
  const willOpen = $('#boomBanner').classList.contains('hidden');
  $('#boomBanner').classList.toggle('hidden');
  if (willOpen) trackEvent('boom_check', 'banner');
  updateBoomBanner();
});
$('#btnCloseBoom').addEventListener('click', () => $('#boomBanner').classList.add('hidden'));

$$('.qlink, .boom-actions a').forEach((a) => {
  a.addEventListener('click', () => {
    const label = a.querySelector('strong')?.textContent?.trim() || a.textContent.trim();
    trackEvent('quick_link', label);
  });
});

// ---------- 30-Day Diary Modal & Diary-Powered Sparklines ----------
const KIND_LABELS = {
  page_view: 'Dashboard Visits',
  camera_open: 'Camera Views',
  camera_filter: 'Corridor Filters',
  boom_check: 'Boom Checks',
  skyline_scan: 'Skyline Smoke Scans',
  layer_toggle: 'Map Layer Toggles',
  radar_loop: 'Radar Loops',
  news_filter: 'News Filters',
  aircraft_focus: 'Aircraft Focuses',
  quick_link: 'Scanner & Portal Clicks',
  manual_sync: 'Manual Syncs',
};

function renderBarList(el, rows, labelKey, emptyMsg) {
  if (!rows?.length) {
    el.innerHTML = `<p class="muted-empty">${emptyMsg}</p>`;
    return;
  }
  const max = Math.max(...rows.map((r) => r.count), 1);
  el.innerHTML = rows
    .map((r) => {
      const pct = Math.max(4, Math.round((r.count / max) * 100));
      const label = labelKey === 'kind' ? (KIND_LABELS[r.kind] || r.kind) : r[labelKey];
      return `
        <div class="bar-row">
          <div class="bar-meta">
            <span class="lbl" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
            <span class="cnt tabular">${r.count}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>`;
    })
    .join('');
}

function fmtEst(unixSec) {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString('en-US', {
    timeZone: 'America/Detroit',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function catClass(cat) {
  if (cat === 'Boom Report') return 'boom';
  if (cat === 'Bug') return 'bug';
  if (cat === 'Camera Request') return 'camera';
  if (cat === 'Feature Idea') return 'feature';
  return '';
}

function updateDiarySparklines(diaryData) {
  const snaps = [...(diaryData?.cityDiary?.recent || [])].reverse();
  const frostVals = snaps.map((s) => s.frostScore).filter((v) => v != null);
  const riverVals = snaps.map((s) => s.riverFt).filter((v) => v != null);
  drawSparkline($('#sparkFrost'), frostVals, '#ff9f0a');
  drawSparkline($('#sparkRiver'), riverVals, '#30d158');
}

async function loadDiary(renderModal = true) {
  try {
    const data = await fetch('/api/diary').then((r) => r.json());
    state.diary = data;
    updateDiarySparklines(data);
    if (!renderModal) return;

    const h = data.habits || {};
    const c = data.cityDiary || {};
    const fb = data.feedback || {};

    $('#diaryFbCount').textContent = fb.total ?? 0;

    const topKind = h.byKind?.[0] ? (KIND_LABELS[h.byKind[0].kind] || h.byKind[0].kind) : '—';
    $('#habitStats').innerHTML = `
      <div class="mini-stat"><span class="k">30d Interactions</span><strong class="tabular">${h.totalEvents ?? 0}</strong></div>
      <div class="mini-stat"><span class="k">Active Days</span><strong class="tabular">${h.activeDays ?? 0} / 30</strong></div>
      <div class="mini-stat"><span class="k">Top Action</span><strong>${escapeHtml(topKind)}</strong></div>
      <div class="mini-stat"><span class="k">Feedback Logged</span><strong class="tabular">${fb.total ?? 0}</strong></div>
    `;
    renderBarList($('#habitTopCams'), h.topCameras, 'camera', 'Click any camera tile or map pin to build your top cameras list.');
    renderBarList($('#habitTopFilters'), h.topFilters, 'label', 'Use corridor filters or dispatch links to track your go-to checks.');
    renderBarList($('#habitByKind'), h.byKind, 'kind', 'No interactions recorded yet.');

    const hourly = h.hourlyEst || Array(24).fill(0);
    const maxHr = Math.max(...hourly, 1);
    $('#habitHourly').innerHTML = hourly
      .map((cnt, hr) => {
        const pct = cnt > 0 ? Math.max(10, Math.round((cnt / maxHr) * 100)) : 5;
        const hrLabel = hr === 0 ? '12 AM' : hr < 12 ? `${hr} AM` : hr === 12 ? '12 PM' : `${hr - 12} PM`;
        return `<div class="hour-bar ${cnt === 0 ? 'empty' : ''}" style="height:${pct}%" title="${hrLabel} EST: ${cnt} event(s)"></div>`;
      })
      .join('');

    $('#cityDiaryStats').innerHTML = `
      <div class="mini-stat"><span class="k">30d Snapshots</span><strong class="tabular">${c.snapshotCount ?? 0}</strong></div>
      <div class="mini-stat"><span class="k">30d Low Temp</span><strong class="tabular">${c.minTempF != null ? Math.round(c.minTempF) + '°F' : '—'}</strong></div>
      <div class="mini-stat"><span class="k">Peak Frost Risk</span><strong class="tabular">${c.maxFrostScore != null ? c.maxFrostScore + ' / 100' : '—'}</strong></div>
      <div class="mini-stat"><span class="k">Peak US AQI</span><strong class="tabular">${c.maxAqi != null ? c.maxAqi : '—'}</strong></div>
    `;

    const snaps = (c.recent || []).slice(0, 24);
    if (!snaps.length) {
      $('#cityDiaryRows').innerHTML = `<tr><td colspan="9" class="muted-empty">First 15-minute city telemetry snapshot is recording shortly…</td></tr>`;
    } else {
      $('#cityDiaryRows').innerHTML = snaps
        .map(
          (s) => `
          <tr class="tabular">
            <td>${escapeHtml(fmtEst(s.ts))}</td>
            <td>${s.tempF != null ? Math.round(s.tempF) + '°F' : '—'}</td>
            <td>${s.pressureHpa != null ? s.pressureHpa.toFixed(1) + ' hPa' : '—'}</td>
            <td>${s.frostScore != null ? `${escapeHtml(s.frostLevel)} (${s.frostScore})` : '—'}</td>
            <td>${s.aqi != null ? `${s.aqi}` : '—'}${s.pm25 != null ? ` · ${s.pm25}` : ''}</td>
            <td>${s.riverFt != null ? s.riverFt.toFixed(2) + ' ft' : '—'}</td>
            <td>${s.kp != null ? s.kp.toFixed(1) : '—'}</td>
            <td>${s.acCount != null ? `${s.acCount} (${s.lowFlyers ?? 0} low)` : '—'}</td>
            <td>${s.localQuakes != null ? s.localQuakes : '—'}</td>
          </tr>`
        )
        .join('');
    }

    const items = fb.items || [];
    if (!items.length) {
      $('#diaryFeedbackList').innerHTML = `<p class="muted-empty">No feedback logged yet. Click "+ Leave Feedback" to drop a note, camera request, or boom report.</p>`;
    } else {
      $('#diaryFeedbackList').innerHTML = items
        .map(
          (item) => `
          <div class="fb-card">
            <div class="fb-card-top">
              <div class="fb-card-tags">
                <span class="fb-cat-tag ${catClass(item.category)}">${escapeHtml(item.category)}</span>
                ${item.neighborhood ? `<span class="meta">${escapeHtml(item.neighborhood)}</span>` : ''}
              </div>
              <span class="muted tabular" style="font-size:0.7rem">${escapeHtml(fmtEst(item.ts))}</span>
            </div>
            <div class="fb-card-msg">${escapeHtml(item.message)}</div>
            ${item.context ? `<div class="fb-card-ctx">${escapeHtml(item.context)}</div>` : ''}
          </div>`
        )
        .join('');
    }
  } catch (_) {
    if (renderModal) showToast('Failed to load 30-day diary', true);
  }
}

function setDiaryTab(tab) {
  state.diaryTab = tab;
  $$('#diaryTabs .seg-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#paneHabits').classList.toggle('hidden', tab !== 'habits');
  $('#paneCity').classList.toggle('hidden', tab !== 'city');
  $('#paneFeedback').classList.toggle('hidden', tab !== 'feedback');
}

function openDiaryModal(tab = 'habits') {
  setDiaryTab(tab);
  $('#diaryModal').classList.remove('hidden');
  loadDiary(true);
}

function closeDiaryModal() {
  $('#diaryModal').classList.add('hidden');
}

$('#btnDiary').addEventListener('click', () => openDiaryModal('habits'));
$('#btnDiaryRefresh').addEventListener('click', () => loadDiary(true));
$('#btnCloseDiary').addEventListener('click', closeDiaryModal);
$('#diaryModalBackdrop').addEventListener('click', closeDiaryModal);
$$('#diaryTabs .seg-tab').forEach((btn) => {
  btn.addEventListener('click', () => setDiaryTab(btn.dataset.tab));
});
$('#btnDiaryNewFeedback').addEventListener('click', () => {
  closeDiaryModal();
  openFeedbackModal();
});

// ---------- Feedback Modal ----------
function buildFeedbackContext() {
  const parts = [`filter=${state.camFilter}`];
  const fq = state.telemetry?.frostQuake;
  if (fq) parts.push(`frost=${fq.level}(${fq.score})`);
  const wx = state.telemetry?.weather;
  if (wx?.tempF != null) parts.push(`temp=${Math.round(wx.tempF)}F`);
  if (state.outages) parts.push(`outages=${state.outages.customersOut}`);
  if (state.airspace) parts.push(`ac=${state.airspace.count}`);
  return parts.join(' · ');
}

function openFeedbackModal() {
  $('#fbContextHint').textContent = `Context: ${buildFeedbackContext()}`;
  $('#feedbackModal').classList.remove('hidden');
  setTimeout(() => $('#fbMessage').focus(), 40);
}

function closeFeedbackModal() {
  $('#feedbackModal').classList.add('hidden');
}

$('#btnFeedback').addEventListener('click', openFeedbackModal);
$('#btnCloseFeedback').addEventListener('click', closeFeedbackModal);
$('#btnCancelFeedback').addEventListener('click', closeFeedbackModal);
$('#feedbackModalBackdrop').addEventListener('click', closeFeedbackModal);

$$('#fbCategories .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('#fbCategories .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.fbCategory = btn.dataset.cat;
  });
});

$('#fbMessage').addEventListener('input', (e) => {
  $('#fbCharCount').textContent = `${e.target.value.length} / 1500`;
});

$('#feedbackForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const message = $('#fbMessage').value.trim();
  const neighborhood = $('#fbNeighborhood').value.trim();
  if (message.length < 3) {
    showToast('Please enter at least 3 characters.', true);
    return;
  }
  const btn = $('#btnSubmitFeedback');
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: state.fbCategory,
        message,
        neighborhood,
        context: buildFeedbackContext(),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save feedback');
    }
    $('#fbMessage').value = '';
    $('#fbNeighborhood').value = '';
    $('#fbCharCount').textContent = '0 / 1500';
    closeFeedbackModal();
    showToast('Feedback saved to Observatory log ✓');
  } catch (err) {
    showToast(err.message || 'Could not save feedback', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit Feedback';
  }
});

// ---------- Sync All & Auto-Refresh Loops ----------
async function syncAll(manual = false) {
  if (manual) trackEvent('manual_sync', 'topbar');
  const btn = $('#btnRefreshAll');
  btn.textContent = '↻ Syncing…';
  await Promise.allSettled([
    loadCameras(),
    loadTelemetry(),
    loadAirspace(),
    loadSeismic(),
    loadOutages(),
    loadTransit(),
    loadRadar(),
    loadNews(),
    loadDiary(false),
  ]);
  const nowStr = fmtClockEst(Date.now());
  $('#lastSyncText').textContent = `Synced ${nowStr}`;
  $('#mapSyncTs').textContent = `SYNCED ${nowStr.toUpperCase()}`;
  btn.textContent = '↻ Sync';
}

$('#btnRefreshAll').addEventListener('click', () => syncAll(true));

trackEvent('page_view', 'dashboard');
syncAll(false);
setInterval(loadAirspace, 12000);
setInterval(refreshVisibleCameraImages, 15000);
setInterval(loadTransit, 20000);
setInterval(loadOutages, 90000);
setInterval(loadTelemetry, 120000);
setInterval(loadSeismic, 120000);
setInterval(loadNews, 120000);
setInterval(loadRadar, 180000);
setInterval(() => loadDiary(false), 300000);
