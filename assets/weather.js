// Chattanooga DMA weather board: animated NEXRAD radar loop, an HRRR
// futurecast, active NWS watches/warnings, and current conditions.
// Every service is keyless and CORS-open, so this runs entirely in the
// browser and works as-is on GitHub Pages.
//
// Radar source note: RainViewer was the first choice but its public tiles now
// cap at zoom 7 and answer z8+ with a placeholder reading "Zoom Level Not
// Supported". Iowa Mesonet (IEM) serves the NWS NEXRAD base-reflectivity
// mosaic as cached tiles through z10, plus five-minute archive frames
// (…-m05m … -m45m), which is what the observed loop walks.
//
// Futurecast note: IEM also serves the NCEP HRRR model's simulated
// reflectivity (REFD) on the *same* N0Q color scale, in 15-minute steps, as
// tiles at  hrrr::REFD-F{minutes}-{YYYYmmddHHMM init}. That is a model
// forecast of reflectivity, not a prediction of specific storm cells, so the
// UI labels it as a forecast and never mixes it into the observed frames.
// Latest-run metadata lives at .../data/gis/images/4326/hrrr/refd_XXXX.json.

const DMA_BOUNDS = [[34.28, -86.18], [35.97, -84.08]];
const DMA_CENTER = [35.05, -85.29];
const RADAR_TILES = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913';
const RADAR_FRAME_MINUTES = [45, 40, 35, 30, 25, 20, 15, 10, 5, 0]; // 0 = current
const HRRR_META = 'https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/';
const HRRR_TILE = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/hrrr::REFD-F';
const HRRR_STEP_MIN = 15;          // HRRR simulated reflectivity is 15-minute out to 18 h
const FUTURECAST_HORIZON_MIN = 120; // how far ahead the loop runs

// Loop timing. The newest observed frame gets a long dwell so the eye can read
// "now" before the loop restarts; forecast frames run a touch slower than the
// observed ones because there is new information in each step.
const FRAME_MS = 360;
const DWELL_NOW_MS = 2200;
const FORECAST_MS = 560;
const LOOP_HOLD_MS = 900;
const SPEEDS = [1, 1.6, 0.6];       // multiplier cycle for the speed chip
const SPEED_LABELS = ['1×', '1.6×', '0.6×'];

const RADAR_REFRESH_MS = 5 * 60_000;
const FUTURECAST_REFRESH_MS = 10 * 60_000;
const ALERTS_REFRESH_MS = 5 * 60_000;
const CONDITIONS_REFRESH_MS = 10 * 60_000;

const CITIES = [
  { name: 'Chattanooga', lat: 35.0456, lon: -85.3097 },
  { name: 'Cleveland', lat: 35.1595, lon: -84.8766 },
  { name: 'Dalton', lat: 34.7698, lon: -84.9702 },
  { name: 'Fort Payne', lat: 34.4443, lon: -85.7196 },
  { name: 'Scottsboro', lat: 34.6723, lon: -85.7161 },
  { name: 'Athens', lat: 35.4429, lon: -84.5919 },
  { name: 'Crossville', lat: 35.9606, lon: -85.0269 },
  { name: 'LaFayette', lat: 34.7048, lon: -85.2819 },
];

const SEVERITY_COLOR = {
  Extreme: '#ff3b30',
  Severe: '#ff7a1a',
  Moderate: '#ffcc00',
  Minor: '#4ea1ff',
  Unknown: '#8b98ad',
};

// Watch/warning/advisory is the distinction that matters on air; NWS severity
// alone does not carry it (a Flood Watch is filed "Severe").
const KIND_RANK = { warning: 0, watch: 1, advisory: 2, statement: 3 };
const KIND_COLOR = {
  warning: '#ff3b30',
  watch: '#ffb02e',
  advisory: '#4ea1ff',
  statement: '#8b98ad',
};
const KIND_PATH_STYLE = {
  warning: { weight: 2.6, dashArray: null, fillOpacity: 0.16 },
  watch: { weight: 2.0, dashArray: '7 5', fillOpacity: 0.07 },
  advisory: { weight: 1.6, dashArray: '3 4', fillOpacity: 0.05 },
  statement: { weight: 1.4, dashArray: '2 5', fillOpacity: 0.04 },
};

const state = {
  observed: [],
  forecast: [],
  frames: [],        // observed + forecast, in order
  index: 0,
  playing: false,
  timer: null,
  showRadar: true,
  showForecast: true,
  showAlerts: true,
  speedIdx: 0,
  alertLayer: null,
  labels: [],
  alerts: [],
};

const $ = (s) => document.querySelector(s);
const pad2 = (n) => String(n).padStart(2, '0');
const localTime = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const utcKey = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`;
};
const getJson = async (url) => {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
};

/* ---------------- map ---------------- */
const map = L.map('map', {
  center: DMA_CENTER,
  zoom: 8,
  minZoom: 6,
  maxZoom: 11,
  zoomControl: false,
  attributionControl: true,
  maxBounds: [[33.6, -87.2], [36.7, -83.2]],
  maxBoundsViscosity: 0.6,
});
map.fitBounds(DMA_BOUNDS);
L.control.zoom({ position: 'topright' }).addTo(map);

// Esri World Dark Gray Canvas: dark, no API key. (CARTO's raster basemaps moved
// behind a key on 2026-09-25 and now answer keyless requests with a placeholder
// tile that reads "API key required" — at HTTP 200, so it is easy to miss.)
L.tileLayer(
  'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  {
    maxZoom: 16,
    attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
  }
).addTo(map);

// DMA outline
L.rectangle(DMA_BOUNDS, {
  color: '#4ea1ff',
  weight: 1,
  dashArray: '4 6',
  opacity: 0.55,
  fill: false,
  interactive: false,
}).addTo(map);

// Town labels — the dark basemap is sparse at this zoom.
for (const c of CITIES) {
  const icon = L.divIcon({
    className: 'town-label',
    html: `<span>${c.name}</span>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
  const m = L.marker([c.lat, c.lon], { icon, interactive: false, keyboard: false }).addTo(map);
  state.labels.push(m);
}

/* ---------------- radar: observed ---------------- */
// No API call needed: the frame set is deterministic (now minus 5-minute steps),
// and a missing frame simply renders an empty tile.
async function loadRadar() {
  try {
    const now = Date.now();
    const slot = Math.floor(now / 300_000) * 300_000; // newest 5-min slot
    const frames = RADAR_FRAME_MINUTES.map((mins) => ({
      time: slot - mins * 60_000,
      url: `${RADAR_TILES}${mins ? `-m${pad2(mins)}m` : ''}/{z}/{x}/{y}.png`,
      forecast: false,
      now: mins === 0,
    }));
    if (!frames.length) throw new Error('no radar frames');
    state.observed = frames;
    rebuildLayers();
    $('#radar-stamp').textContent = `updated ${localTime(now)}`;
    $('#toggle-radar').disabled = false;
  } catch (err) {
    console.error('radar failed', err);
    $('#radar-stamp').textContent = 'radar unavailable';
  }
}

/* ---------------- radar: HRRR futurecast ---------------- */
// Frame times must be anchored to *now*, not to the model run: IEM publishes a
// run roughly 2–2.5 h after its init, so the useful forecast minutes are
// whatever lies ahead of the clock, not the first two hours after init.
async function loadFuturecast() {
  const glob = $('#toggle-forecast');
  try {
    const meta = await getJson(`${HRRR_META}refd_0000.json`);
    const initMs = Date.parse(meta.model_init_utc);
    if (!Number.isFinite(initMs)) throw new Error('no model init in metadata');
    const initKey = utcKey(initMs);

    const now = Date.now();
    const first = Math.ceil((now - initMs) / 60_000 / HRRR_STEP_MIN) * HRRR_STEP_MIN;
    const wanted = [];
    for (let m = first; m <= first + FUTURECAST_HORIZON_MIN; m += HRRR_STEP_MIN) wanted.push(m);

    // One tiny metadata file per candidate confirms the frame exists for this
    // run and gives its exact valid time.
    const checks = await Promise.all(
      wanted.map(async (m) => {
        try {
          const j = await getJson(`${HRRR_META}refd_${String(m).padStart(4, '0')}.json`);
          return { m, init: Date.parse(j.model_init_utc), valid: Date.parse(j.model_forecast_utc) };
        } catch {
          return { m, init: NaN, valid: NaN };
        }
      })
    );

    const frames = [];
    for (const c of checks) {
      if (!Number.isFinite(c.valid)) continue;
      if (Math.abs(c.init - initMs) > 1000) continue;   // this minute not built for the latest run
      if (c.valid < now - 60_000) continue;             // already in the observed past
      if (c.valid > now + FUTURECAST_HORIZON_MIN * 60_000) continue; // keep the loop inside the stated horizon
      frames.push({
        time: c.valid,
        url: `${HRRR_TILE}${String(c.m).padStart(4, '0')}-${initKey}/{z}/{x}/{y}.png`,
        forecast: true,
        minute: c.m,
      });
    }
    if (!frames.length) throw new Error('no futurecast frames ahead of now');

    state.forecast = frames;
    state.fcInit = initMs;
    glob.disabled = false;
    glob.closest('label').classList.remove('unavailable');
    rebuildLayers();
  } catch (err) {
    console.warn('futurecast unavailable', err);
    state.forecast = [];
    glob.disabled = true;
    glob.closest('label').classList.add('unavailable');
    $('#fc-note').hidden = true;
    rebuildLayers();
  }
}


/* ---------------- frame assembly + playback ---------------- */
function rebuildLayers() {
  const frames = state.showForecast && state.forecast.length
    ? [...state.observed, ...state.forecast]
    : [...state.observed];
  state.frames = frames;

  for (const l of state.layers || []) map.removeLayer(l);
  state.layers = frames.map((f) =>
    L.tileLayer(f.url, {
      opacity: 0.8,
      tileSize: 256,
      maxNativeZoom: 10,
      maxZoom: 16,
      zIndex: 400,
      attribution: 'Radar &copy; NOAA/NWS via Iowa Environmental Mesonet',
    })
  );

  $('#timeline').max = String(Math.max(0, frames.length - 1));
  state.index = Math.max(0, Math.min(state.index, frames.length - 1));
  markForecastSegment();
  showFrame(state.index);
}

function markForecastSegment() {
  const total = state.frames.length;
  const observed = state.observed.length;
  const hasFc = state.showForecast && state.forecast.length > 0 && observed > 0;
  $('#seg-fc').hidden = !hasFc;
  $('#fc-note').hidden = !hasFc;
  // The observed block ends on the newest observation, which is index
  // (observed - 1) of the (total - 1) steps the slider actually has.
  const splitPct = total > 1 ? ((observed - 1) / (total - 1)) * 100 : 100;
  $('#seg-obs').style.width = `${hasFc ? splitPct : 100}%`;
}

function showFrame(i) {
  if (!state.frames.length) return;
  state.index = Math.max(0, Math.min(i, state.frames.length - 1));
  state.layers.forEach((l, idx) => {
    if (idx === state.index) {
      if (!map.hasLayer(l)) l.addTo(map);
    } else if (map.hasLayer(l)) {
      map.removeLayer(l);
    }
  });

  const f = state.frames[state.index];
  $('#timeline').value = String(state.index);
  $('#frame-time').textContent = localTime(f.time);

  let label;
  if (f.forecast) {
    const ahead = Math.round((f.time - Date.now()) / 60_000);
    label = `forecast +${Math.max(0, ahead)} min`;
  } else {
    // The newest composite is stamped on the 5-minute slot it was built for, so
    // it can legitimately read a few minutes old — it is still "now" on screen.
    const ageMin = Math.round((Date.now() - f.time) / 60_000);
    label = f.now && ageMin <= 6 ? 'now' : `${ageMin} min ago`;
  }

  const mode = $('#frame-mode');
  mode.textContent = state.showRadar ? label : f.forecast ? `${label} · radar off` : 'radar off';
  mode.className = f.forecast ? 'forecast' : '';
  $('#fc-watermark').hidden = !f.forecast;
  $('#map-shell').classList.toggle('fc', !!f.forecast);
}

function delayFor(i) {
  const mult = SPEEDS[state.speedIdx];
  const f = state.frames[i];
  if (!f) return FRAME_MS * mult;
  const nextIsStart = i + 1 >= state.frames.length;
  let ms = f.forecast ? FORECAST_MS : f.now ? DWELL_NOW_MS : FRAME_MS;
  if (nextIsStart) ms += LOOP_HOLD_MS;
  return ms * mult;
}

function schedule() {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    if (!state.playing) return;
    showFrame((state.index + 1) % state.frames.length);
    schedule();
  }, delayFor(state.index));
}

function play() {
  if (state.playing || !state.frames.length) return;
  state.playing = true;
  $('#play').classList.add('playing');
  $('#play').textContent = '❚❚';
  if (state.index >= state.frames.length - 1) state.index = 0;
  schedule();
}

function pause() {
  state.playing = false;
  $('#play').classList.remove('playing');
  $('#play').textContent = '▶';
  clearTimeout(state.timer);
}

/* ---------------- alerts ---------------- */
// Zone filtering, kind classification and timing all come from assets/alerts.js
// so the main board's strip and this page's map can never disagree.
const { alertKind, alertEnd, untilText, endLabel, fetchDmaAlerts, dmaLabel } = window.HCAlerts;

const zoneCache = new Map();

async function zoneGeometry(url) {
  if (zoneCache.has(url)) return zoneCache.get(url);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/geo+json' } });
    const g = await r.json();
    const geom = g.geometry || null;
    zoneCache.set(url, geom);
    return geom;
  } catch {
    zoneCache.set(url, null);
    return null;
  }
}

async function loadAlerts() {
  try {
    const alerts = await fetchDmaAlerts();

    state.alerts = alerts;

    if (state.alertLayer) {
      map.removeLayer(state.alertLayer);
      state.alertLayer = null;
    }
    const group = L.layerGroup();

    for (const a of alerts) {
      const p = a.props;
      const kind = alertKind(p);
      const color = KIND_COLOR[kind] || SEVERITY_COLOR[p.severity] || SEVERITY_COLOR.Unknown;
      const shape = KIND_PATH_STYLE[kind] || KIND_PATH_STYLE.statement;
      const style = {
        color,
        weight: shape.weight,
        dashArray: shape.dashArray,
        fillColor: color,
        fillOpacity: shape.fillOpacity,
      };

      const end = alertEnd(p);
      const dmaNames = [...new Set(a.hits.map((h) => h.name).filter(Boolean))];
      const totalZones = (p.geocode && p.geocode.UGC ? p.geocode.UGC.length : 0) || 0;
      const others = Math.max(0, totalZones - a.hits.length);
      const popup = `<strong>${escapeHtml(p.event || '')}</strong>
        <span class="pop-kind" style="color:${color}">${kind.toUpperCase()}</span><br>
        <span class="pop-area"><b>DMA:</b> ${escapeHtml(dmaNames.join(', ') || 'in region')}${
          others ? ` <span class="pop-other">(+${others} other ${others === 1 ? 'county' : 'counties'} in this alert)</span>` : ''
        }</span><br>
        <em>${Number.isFinite(end) ? `ends ${endLabel(end)} · ${untilText(end)}` : ''}</em>
        ${p.headline ? `<br><br>${escapeHtml(p.headline).slice(0, 300)}` : ''}
        ${p.instruction ? `<br><br>${escapeHtml(p.instruction).slice(0, 400)}` : ''}`;

      // Warnings carry their own polygon. Watches and advisories are zoned, so
      // draw only the DMA counties of the zone list — the full watch can span
      // 46 counties across three states and would swamp the board.
      const geoms = [];
      if (a.feature.geometry) {
        geoms.push(a.feature.geometry);
      } else {
        const urls = [...new Set(a.hits.map((h) => h.url))];
        const found = await Promise.all(urls.map(zoneGeometry));
        for (const g of found) if (g) geoms.push(g);
      }
      for (const g of geoms) {
        L.geoJSON(g, { style, interactive: true }).bindPopup(popup).addTo(group);
      }
    }

    if (state.showAlerts) group.addTo(map);
    state.alertLayer = group;

    renderAlerts(alerts);
    renderAlertStrip(alerts);
  } catch (err) {
    console.error('alerts failed', err);
    $('#alerts-note').textContent = 'NWS alerts unavailable right now.';
  }
}

function renderAlerts(alerts) {
  const list = $('#alerts-list');
  const note = $('#alerts-note');
  const warnings = alerts.filter((a) => alertKind(a.props) === 'warning').length;
  const watches = alerts.filter((a) => alertKind(a.props) === 'watch').length;

  const wc = $('#warn-count');
  const tc = $('#watch-count');
  wc.textContent = warnings;
  tc.textContent = watches;
  wc.className = warnings ? 'w' : 'w0';
  tc.className = watches ? 'w' : 'w0';

  if (!alerts.length) {
    list.innerHTML = '';
    note.textContent = 'No active watches, warnings or advisories in the DMA.';
    return;
  }

  const parts = [];
  if (warnings) parts.push(`${warnings} warning${warnings > 1 ? 's' : ''}`);
  if (watches) parts.push(`${watches} watch${watches > 1 ? 'es' : ''}`);
  note.textContent = `${parts.join(' · ') || `${alerts.length} active`} in the DMA. Click one to zoom.`;

  list.innerHTML = alerts
    .map((a, i) => {
      const p = a.props;
      const kind = alertKind(p);
      const end = alertEnd(p);
      return `<li class="kind-${kind}" data-idx="${i}">
        <div class="row"><span class="pill ${kind}">${kind}</span>
          <span class="ev">${escapeHtml(p.event || '')}</span></div>
        <div class="where">${escapeHtml(dmaLabel(a, 4))}</div>
        <div class="until">${Number.isFinite(end) ? `until ${endLabel(end)} · ${untilText(end)} left` : ''}</div>
      </li>`;
    })
    .join('');

  list.querySelectorAll('li').forEach((el) => {
    el.addEventListener('click', () => {
      const a = alerts[Number(el.dataset.idx)];
      const layers = [];
      state.alertLayer.eachLayer((l) => {
        const c = l.getPopup() && l.getPopup().getContent();
        if (c && c.includes(escapeHtml(a.props.event))) layers.push(l);
      });
      if (layers.length) {
        map.fitBounds(L.featureGroup(layers).getBounds().pad(0.3));
        layers[0].openPopup();
      }
    });
  });
}

// Strip across the top of the map: warnings first, then watches. Advisories
// stay in the side list — four advisory chips are noise, one tornado warning
// is the whole point of the strip.
function renderAlertStrip(alerts) {
  const strip = $('#alert-strip');
  const urgent = alerts.filter((a) => ['warning', 'watch'].includes(alertKind(a.props)));
  if (!urgent.length || !state.showAlerts) {
    strip.hidden = true;
    strip.innerHTML = '';
    return;
  }
  const maxCards = window.matchMedia('(max-width: 700px)').matches ? 2 : 4;
  const shown = urgent.slice(0, maxCards);
  strip.innerHTML = shown
    .map((a) => {
      const p = a.props;
      const kind = alertKind(p);
      const end = alertEnd(p);
      const left = Number.isFinite(end) ? untilText(end) : '';
      return `<button class="alert-card ${kind}" type="button" data-idx="${alerts.indexOf(a)}">
        <span class="k">${kind === 'warning' ? '<span class="bang" aria-hidden="true">!</span>' : ''}${kind}</span>
        <span class="e">${escapeHtml(p.event || '')}</span>
        <span class="a">${escapeHtml(dmaLabel(a, 2))}${left ? ` · ${left}` : ''}</span>
      </button>`;
    })
    .join('') + (urgent.length > shown.length
      ? `<span class="alert-more">+${urgent.length - shown.length} more</span>`
      : '');
  strip.hidden = false;

  strip.querySelectorAll('.alert-card').forEach((el) => {
    el.addEventListener('click', () => {
      const a = alerts[Number(el.dataset.idx)];
      const layers = [];
      state.alertLayer.eachLayer((l) => {
        const c = l.getPopup() && l.getPopup().getContent();
        if (c && c.includes(escapeHtml(a.props.event))) layers.push(l);
      });
      if (layers.length) {
        map.fitBounds(L.featureGroup(layers).getBounds().pad(0.3));
        layers[0].openPopup();
      }
    });
  });
}

/* ---------------- conditions ---------------- */
const WMO = {
  0: ['☀️', 'clear'], 1: ['🌤️', 'mostly clear'], 2: ['⛅', 'partly cloudy'], 3: ['☁️', 'overcast'],
  45: ['🌫️', 'fog'], 48: ['🌫️', 'freezing fog'],
  51: ['🌦️', 'light drizzle'], 53: ['🌦️', 'drizzle'], 55: ['🌦️', 'heavy drizzle'],
  61: ['🌧️', 'light rain'], 63: ['🌧️', 'rain'], 65: ['🌧️', 'heavy rain'],
  66: ['🌧️', 'freezing rain'], 67: ['🌧️', 'freezing rain'],
  71: ['🌨️', 'light snow'], 73: ['🌨️', 'snow'], 75: ['❄️', 'heavy snow'], 77: ['🌨️', 'snow grains'],
  80: ['🌦️', 'showers'], 81: ['🌧️', 'showers'], 82: ['⛈️', 'heavy showers'],
  85: ['🌨️', 'snow showers'], 86: ['❄️', 'heavy snow showers'],
  95: ['⛈️', 'thunderstorm'], 96: ['⛈️', 'storm with hail'], 99: ['⛈️', 'severe storm with hail'],
};
const describe = (code) => WMO[code] || ['•', 'n/a'];

async function loadConditions() {
  const lats = CITIES.map((c) => c.lat).join(',');
  const lons = CITIES.map((c) => c.lon).join(',');
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    '&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,weather_code' +
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FNew_York';
  try {
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();
    const rows = Array.isArray(data) ? data : [data];
    $('#conditions').innerHTML = rows
      .map((row, i) => {
        const c = CITIES[i] || {};
        const cur = row.current || {};
        const [icon, label] = describe(cur.weather_code);
        const dir = cur.wind_direction_10m;
        const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((dir % 360) / 45)) % 8] || '';
        return `<li>
          <span class="city"><span class="wmo">${icon}</span>${escapeHtml(c.name || '')}</span>
          <span class="temp">${Math.round(cur.temperature_2m)}°</span>
          <span class="meta">${label} · feels ${Math.round(cur.apparent_temperature)}° · ${Math.round(cur.wind_speed_10m)} mph ${compass}</span>
        </li>`;
      })
      .join('');
  } catch (err) {
    console.error('conditions failed', err);
    $('#conditions').innerHTML = '<li class="meta">Conditions unavailable right now.</li>';
  }
}

/* ---------------- helpers ---------------- */
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- controls ---------------- */
$('#play').addEventListener('click', () => (state.playing ? pause() : play()));

$('#timeline').addEventListener('input', (e) => {
  pause();
  showFrame(Number(e.target.value));
});

$('#toggle-radar').addEventListener('change', (e) => {
  state.showRadar = e.target.checked;
  if (!state.showRadar) {
    state.layers.forEach((l) => map.hasLayer(l) && map.removeLayer(l));
    $('#frame-mode').textContent = 'radar off';
  } else {
    showFrame(state.index);
  }
});

$('#toggle-forecast').addEventListener('change', (e) => {
  state.showForecast = e.target.checked;
  localStorage.setItem('hc911.radar.futurecast', e.target.checked ? '1' : '0');
  if (state.showForecast && !state.forecast.length) loadFuturecast();
  rebuildLayers();
});

$('#toggle-alerts').addEventListener('change', (e) => {
  state.showAlerts = e.target.checked;
  if (!state.alertLayer) return;
  if (state.showAlerts) state.alertLayer.addTo(map);
  else map.removeLayer(state.alertLayer);
  $('#alert-strip').hidden = !state.showAlerts || !state.alerts.length;
  if (state.showAlerts) renderAlertStrip(state.alerts);
});

$('#toggle-labels').addEventListener('change', (e) => {
  state.labels.forEach((m) => (e.target.checked ? m.addTo(map) : map.removeLayer(m)));
});

$('#speed').addEventListener('click', () => {
  state.speedIdx = (state.speedIdx + 1) % SPEEDS.length;
  $('#speed').textContent = SPEED_LABELS[state.speedIdx];
  localStorage.setItem('hc911.radar.speed', String(state.speedIdx));
  if (state.playing) schedule();
});

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return;
  const t = e.target;
  if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
  e.preventDefault();
  state.playing ? pause() : play();
});

// The control bar wraps to two or three rows on narrow screens, so the legend
// and forecast badge ride a measured offset instead of a guessed one.
function syncOverlayOffsets() {
  const bar = document.querySelector('.radar-bar');
  if (!bar) return;
  const h = Math.ceil(bar.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--bar-h', `${h + 24}px`);
}
window.addEventListener('resize', () => { syncOverlayOffsets(); if (state.alerts.length) renderAlertStrip(state.alerts); });
if (window.ResizeObserver) new ResizeObserver(syncOverlayOffsets).observe(document.querySelector('.radar-bar'));
syncOverlayOffsets();

setInterval(() => {
  $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });
}, 1000);
$('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });

/* ---------------- boot ---------------- */
(function restorePrefs() {
  const fc = localStorage.getItem('hc911.radar.futurecast');
  if (fc === '0') {
    state.showForecast = false;
    $('#toggle-forecast').checked = false;
  }
  const sp = Number(localStorage.getItem('hc911.radar.speed'));
  if (Number.isInteger(sp) && sp >= 0 && sp < SPEEDS.length) {
    state.speedIdx = sp;
    $('#speed').textContent = SPEED_LABELS[sp];
  }
})();

(async function init() {
  await loadRadar();
  play();                       // radar loops on arrival
  loadAlerts();
  loadConditions();
  if (state.showForecast) await loadFuturecast();
  setInterval(loadRadar, RADAR_REFRESH_MS);
  setInterval(() => state.showForecast && loadFuturecast(), FUTURECAST_REFRESH_MS);
  setInterval(loadAlerts, ALERTS_REFRESH_MS);
  setInterval(loadConditions, CONDITIONS_REFRESH_MS);
})();
