const GR_CENTER = [42.9634, -85.6681];

const state = {
  cameras: [],
  filteredCameras: [],
  camFilter: 'skyline',
  camSearch: '',
  telemetry: null,
  airspace: null,
  seismic: null,
  news: null,
  newsFilter: 'all',
  radar: { host: '', frames: [], idx: 0, playing: false, timer: null, layer: null },
  layersVisible: { cameras: true, aircraft: true, radar: true, seismic: true },
  modalCamId: null,
  modalTimer: null,
  skylineTimer: null,
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------- Clock ----------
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

function relTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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
const seismicLayer = L.layerGroup().addTo(map);

// ---------- Layer Toggles ----------
$$('.layer-toggles .chip[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.layer;
    state.layersVisible[key] = !state.layersVisible[key];
    btn.classList.toggle('active', state.layersVisible[key]);
    if (key === 'cameras') state.layersVisible.cameras ? cameraLayer.addTo(map) : map.removeLayer(cameraLayer);
    if (key === 'aircraft') state.layersVisible.aircraft ? aircraftLayer.addTo(map) : map.removeLayer(aircraftLayer);
    if (key === 'seismic') state.layersVisible.seismic ? seismicLayer.addTo(map) : map.removeLayer(seismicLayer);
    if (key === 'radar') {
      if (state.layersVisible.radar) renderRadarFrame();
      else if (state.radar.layer) { map.removeLayer(state.radar.layer); state.radar.layer = null; }
    }
  });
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
  const d = new Date(f.time * 1000);
  $('#radarTime').textContent = `Radar: ${d.toLocaleTimeString('en-US', { timeZone: 'America/Detroit', hour: 'numeric', minute: '2-digit' })}`;
}

$('#btnRadarPlay').addEventListener('click', () => {
  const btn = $('#btnRadarPlay');
  state.radar.playing = !state.radar.playing;
  btn.classList.toggle('active', state.radar.playing);
  btn.textContent = state.radar.playing ? '⏸ Loop' : '▶ Loop';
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

// ---------- Cameras ----------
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
    .map(
      (c) => `
      <div class="cam-tile" data-cam-id="${c.id}" title="${escapeHtml(c.title)}">
        <img src="/api/camera-image/${c.id}?t=${ts}" loading="lazy" alt="${escapeHtml(c.title)}" />
        <span class="cam-live-dot">LIVE</span>
        <div class="cam-overlay">
          <span class="cam-title">${escapeHtml(c.title)}</span>
          <span class="cam-dist tabular">${c.distMi} mi</span>
        </div>
      </div>`
    )
    .join('');

  grid.querySelectorAll('.cam-tile').forEach((el) => {
    el.addEventListener('click', () => openCameraModal(Number(el.dataset.camId)));
  });
}

function refreshVisibleCameraImages() {
  const ts = Date.now();
  $$('#camGrid .cam-tile img').forEach((img) => {
    const base = img.src.split('?')[0];
    const tmp = new Image();
    tmp.onload = () => { img.src = tmp.src; };
    tmp.src = `${base}?t=${ts}`;
  });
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
  renderCameraMarkers();
  applyCameraFilter();
}

$$('#camFilters .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('#camFilters .chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.camFilter = btn.dataset.filter;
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
  $('#modalCamTitle').textContent = cam.title;
  $('#modalCamMeta').textContent = `MDOT CAM #${cam.id} · ${cam.distMi} MI FROM DOWNTOWN · ${cam.direction || 'LIVE FEED'}`;
  const updateImg = () => {
    const ts = Date.now();
    const tmp = new Image();
    tmp.onload = () => {
      $('#modalCamImg').src = tmp.src;
      $('#modalStamp').textContent = `LIVE · ${new Date().toLocaleTimeString('en-US', { timeZone: 'America/Detroit' })}`;
    };
    tmp.src = `/api/camera-image/${cam.id}?t=${ts}`;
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
    .map(
      (c) => `
      <div class="cam-tile" data-sky-id="${c.id}">
        <img src="/api/camera-image/${c.id}?t=${ts}" alt="${escapeHtml(c.title)}" />
        <span class="cam-live-dot">LIVE</span>
        <div class="cam-overlay">
          <span class="cam-title">${escapeHtml(c.title)}</span>
          <span class="cam-dist tabular">${c.distMi} mi</span>
        </div>
      </div>`
    )
    .join('');
  $$('#skylineMosaic .cam-tile').forEach((el) => {
    el.addEventListener('click', () => {
      closeSkylineModal();
      openCameraModal(Number(el.dataset.skyId));
    });
  });
}

function openSkylineModal() {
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
  if (e.key === 'Escape') { closeCameraModal(); closeSkylineModal(); }
  if (state.modalCamId != null && e.key === 'ArrowRight') stepModalCam(1);
  if (state.modalCamId != null && e.key === 'ArrowLeft') stepModalCam(-1);
});

// ---------- Telemetry (Weather, Frost Quake, AQI, River, Kp) ----------
async function loadTelemetry() {
  const data = await fetch('/api/telemetry').then((r) => r.json());
  state.telemetry = data;
  const { weather, frostQuake, alerts, airQuality, river, spaceWeather } = data;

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
    badge.className = `status-pill ${frostQuake.score >= 45 ? 'warn' : 'ok'}`;
    if (frostQuake.score >= 70) badge.className = 'status-pill danger';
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

  // Weather
  if (weather) {
    $('#wxTemp').textContent = weather.tempF != null ? `${Math.round(weather.tempF)}°` : '--°';
    $('#wxDesc').textContent = weather.description || 'Live Conditions';
    const gust = weather.windGustMph ? ` (gust ${Math.round(weather.windGustMph)})` : '';
    $('#wxFeels').textContent = `Feels like ${weather.feelsLikeF != null ? Math.round(weather.feelsLikeF) + '°' : '--'} · Wind ${weather.windMph ?? '--'} mph${gust}`;
    $('#wxPressure').textContent = weather.pressureHpa != null ? `${weather.pressureHpa} hPa` : '—';
    $('#wxVis').textContent = weather.visibilityMi != null ? `${weather.visibilityMi} mi` : '—';
    $('#wxHum').textContent = weather.humidityPct != null ? `${weather.humidityPct}%` : '—';
  }

  // Air Quality / Smoke
  if (airQuality) {
    const sb = $('#smokeBadge');
    if (airQuality.smokeFlag) {
      sb.textContent = 'Smoke Elevated';
      sb.className = 'status-pill danger';
    } else if ((airQuality.usAqi ?? 0) > 50) {
      sb.textContent = `Moderate AQI ${airQuality.usAqi}`;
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
  $('#mapAcCount').textContent = data.count;
  $('#statAcTotal').textContent = data.count;
  $('#statAcLow').textContent = data.lowFlyers;
  $('#statAcHeli').textContent = data.helicopters;
  $('#statAcMil').textContent = data.nearbyMil?.length ?? 0;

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

  // Plot aircraft on map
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

  // Render list (prioritize military / emergency / low / closest)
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
        const tags = [
          ac.isMil ? 'MIL' : '',
          ac.isHeli ? 'HELI' : '',
          ac.isLow ? 'LOW' : '',
          ac.type || '',
        ].filter(Boolean).join(' · ');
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
  renderNews();
  updateBoomBanner();
}

$$('.news-section .chip[data-news]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.news-section .chip[data-news]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.newsFilter = btn.dataset.news;
    renderNews();
  });
});

// ---------- Boom Check Diagnostic ----------
function updateBoomBanner() {
  const fq = state.telemetry?.frostQuake;
  const aq = state.telemetry?.airQuality;
  const air = state.airspace;
  const seis = state.seismic;

  const causes = [];
  if (fq && fq.score >= 45) causes.push(`Frost Quake conditions (${fq.level} · ${fq.score}/100)`);
  if (seis && seis.local24hCount > 0) causes.push(`${seis.local24hCount} USGS seismic event(s) in 24h`);
  if (air && (air.militaryLocal > 0 || air.lowFlyers > 0)) causes.push(`${air.militaryLocal} military / ${air.lowFlyers} low aircraft nearby`);
  if (aq?.smokeFlag) causes.push(`Elevated smoke / PM2.5 (${aq.pm25})`);

  $('#boomVerdict').textContent = causes.length
    ? `Active signals: ${causes.join(' • ')}`
    : 'No active USGS quake, smoke plume, or military aircraft directly overhead — check Skyline Scan, Fire Scanner & r/grandrapids.';

  $('#boomGrid').innerHTML = `
    <div class="boom-pill">
      <span class="k">Frost Quake (Cryoseism)</span>
      <strong>${fq ? `${fq.level} (${fq.score}/100)` : '—'}</strong>
      <span class="sub">${fq ? `${fq.dropF}°F drop · Soil ${fq.soil0F ?? '--'}°F` : ''}</span>
    </div>
    <div class="boom-pill">
      <span class="k">USGS Seismic (24h)</span>
      <strong>${seis ? `${seis.local24hCount} Local Event(s)` : '—'}</strong>
      <span class="sub">${seis?.events?.[0] ? `Latest: M${seis.events[0].mag} (${seis.events[0].distMi} mi)` : 'Network quiet'}</span>
    </div>
    <div class="boom-pill">
      <span class="k">Airspace Overhead</span>
      <strong>${air ? `${air.lowFlyers} Low · ${air.militaryLocal} Mil` : '—'}</strong>
      <span class="sub">${air ? `${air.count} aircraft within 40 nm · ${air.helicopters} helis` : ''}</span>
    </div>
    <div class="boom-pill">
      <span class="k">Smoke &amp; Air Quality</span>
      <strong>${aq ? (aq.smokeFlag ? 'Elevated Smoke' : `Clear (AQI ${aq.usAqi})`) : '—'}</strong>
      <span class="sub">${aq ? `PM2.5: ${aq.pm25} · CO: ${Math.round(aq.co)} µg/m³` : ''}</span>
    </div>
  `;
}

$('#btnBoomCheck').addEventListener('click', () => {
  $('#boomBanner').classList.toggle('hidden');
  updateBoomBanner();
});
$('#btnCloseBoom').addEventListener('click', () => $('#boomBanner').classList.add('hidden'));

// ---------- Sync All & Auto-Refresh Loops ----------
async function syncAll() {
  const btn = $('#btnRefreshAll');
  btn.textContent = '↻ Syncing…';
  await Promise.allSettled([loadCameras(), loadTelemetry(), loadAirspace(), loadSeismic(), loadRadar(), loadNews()]);
  btn.textContent = '↻ Sync';
}

$('#btnRefreshAll').addEventListener('click', syncAll);

syncAll();
setInterval(loadAirspace, 12000);
setInterval(refreshVisibleCameraImages, 15000);
setInterval(loadTelemetry, 120000);
setInterval(loadSeismic, 120000);
setInterval(loadNews, 120000);
setInterval(loadRadar, 180000);
