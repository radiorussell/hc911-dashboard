// Hamilton County Ops Board — static dashboard.
// Data comes from data/calls.json and data/news.json, which a GitHub Action
// regenerates from the hc911 feed and local RSS. No CORS involved: same origin.

const REFRESH_MS = 60_000;
const WX_REFRESH_MS = 5 * 60_000;
const SEEN_CALLS = 'hc911.seenCalls';
const SEEN_NEWS = 'hc911.seenNews';
const SCANNER_HIDDEN = 'hc911.scannerHidden';

const state = {
  incidents: [],
  news: [],
  filter: 'all',
  query: '',
  wxAlerts: [],
  seenCalls: new Set(JSON.parse(localStorage.getItem(SEEN_CALLS) || '[]')),
  seenNews: new Set(JSON.parse(localStorage.getItem(SEEN_NEWS) || '[]')),
};

const $ = (sel) => document.querySelector(sel);

/* ---------------- formatting ---------------- */
const timeFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const relFmt = new Intl.RelativeTimeFormat([], { numeric: 'auto' });

function clockTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : timeFmt.format(d);
}

function ago(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return relFmt.format(-mins, 'minute');
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return relFmt.format(-hrs, 'hour');
  return relFmt.format(-Math.round(hrs / 24), 'day');
}

const statusClass = (s) =>
  ({ Queued: 'queued', Enroute: 'enroute', 'On Scene': 'scene', Transporting: 'transport', 'At Hospital': 'hospital' }[s] || 'queued');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- rendering ---------------- */
function visibleIncidents() {
  const q = state.query.trim().toLowerCase();
  return state.incidents.filter((i) => {
    if (state.filter === 'notable' && !i.notable) return false;
    if (state.filter !== 'all' && state.filter !== 'notable' && !(i.agency_types || []).includes(state.filter)) return false;
    if (!q) return true;
    return [i.type, i.address, i.city, i.zone, i.jurisdiction, i.sequence]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
}

function renderCalls() {
  const rows = visibleIncidents();
  const tbody = $('#calls-table tbody');
  tbody.innerHTML = rows
    .map((i) => {
      const isNew = !state.seenCalls.has(i.id);
      const map = i.lat && i.lon ? `https://maps.google.com/?q=${i.lat},${i.lon}` : '';
      return `<tr class="${i.notable ? 'notable' : ''} ${isNew ? 'is-new' : ''}">
        <td class="time">${clockTime(i.created)}</td>
        <td><span class="pill ${statusClass(i.status)}">${esc(i.status)}</span></td>
        <td class="event">${esc(i.type)}${i.notable ? '<span class="badge">watch</span>' : ''}<span class="units">${i.units > 1 ? i.units + ' units' : ''}</span></td>
        <td class="addr">${esc(i.jurisdiction)}<small>${esc(i.sequence || '')}</small></td>
        <td class="addr">${map ? `<a class="maplink" href="${map}" target="_blank" rel="noopener">${esc(i.address)}</a>` : esc(i.address)}
          <small>${esc(i.cross || '')}</small></td>
        <td class="area">${esc(i.city)}</td>
        <td class="pri">${/PRI 1/.test(i.priority) ? '<span class="p1">P1</span>' : esc((i.priority || '').replace('PRI ', 'P'))}</td>
      </tr>`;
    })
    .join('');
  $('#calls-empty').hidden = rows.length > 0;
  $('#count-incidents').textContent = state.incidents.length;
  for (const id of rows.map((r) => r.id)) state.seenCalls.add(id);
  localStorage.setItem(SEEN_CALLS, JSON.stringify([...state.seenCalls].slice(-800)));
}

function renderNews() {
  $('#news-list').innerHTML = state.news
    .map((n) => {
      const fresh = !state.seenNews.has(n.link);
      return `<li class="news-item ${fresh ? 'fresh' : ''}">
        <a href="${esc(n.link)}" target="_blank" rel="noopener">
          <div class="headline">${esc(n.title)}</div>
          <div class="meta"><span class="src">${esc(n.source)}</span><span>${ago(n.published)}</span></div>
        </a></li>`;
    })
    .join('');
  $('#news-count').textContent = `${state.news.length} headlines`;
  for (const n of state.news) state.seenNews.add(n.link);
  localStorage.setItem(SEEN_NEWS, JSON.stringify([...state.seenNews].slice(-500)));
}

// Compact stamp for the header: "32m ago" reads better in a dense number row
// than the prose form the headline list uses.
function agoShort(iso) {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (isNaN(d)) return 'unknown';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function renderStamp(iso) {
  $('#stamp').textContent = agoShort(iso);
  $('#stamp').title = iso ? new Date(iso).toLocaleString() : '';
}

/* ---------------- data ---------------- */
async function load() {
  try {
    const [calls, news] = await Promise.all([
      fetch('data/calls.json?t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json()),
      fetch('data/news.json?t=' + Date.now(), { cache: 'no-store' }).then((r) => r.json()),
    ]);
    state.incidents = calls.incidents || [];
    state.news = news.items || [];
    const dayEl = $('#count-day');
    const dayVal = calls.counts?.day;
    if (typeof dayVal === 'number' && calls.counts?.day_basis === 'midnight') {
      dayEl.textContent = dayVal.toLocaleString();
      dayEl.title = 'Incidents dispatched since local midnight (counted from HC911 sequence numbers)';
    } else {
      // HC911's own daily total is broken upstream — it reads 0 on their
      // homepage too — so show nothing rather than a wrong number.
      dayEl.textContent = '—';
      dayEl.title = "HC911's daily counter reports 0 upstream; this board counts from the next midnight.";
    }
    $('#count-year').textContent = calls.counts?.year ? calls.counts.year.toLocaleString() : '—';
    renderStamp(calls.updated);
    renderCalls();
    renderNews();
  } catch (err) {
    $('#stamp').textContent = 'feed error';
    console.error('load failed', err);
  }
}

/* ---------------- watches & warnings strip ---------------- */
// NWS alerts are keyless and CORS-open, so the browser fetches them directly.
// Filtering, kind classification and DMA county attribution live in
// assets/alerts.js, shared with the weather board.
const wxStrip = $('#wx-strip');
const wxChips = $('#wx-chips');
const wxExtra = $('#wx-extra');
// Chips are sized by content, so the cap follows the viewport rather than a
// measurement: too many chips and the row slides under the links.
const wxCap = () => {
  const w = window.innerWidth;
  if (w <= 760) return 1;       // phones: one chip plus a count
  if (w < 1200) return 2;
  if (w < 1500) return 3;
  return 4;
};

function renderWxStrip(alerts) {
  const urgent = alerts.filter((a) => ['warning', 'watch'].includes(HCAlerts.alertKind(a.props)));
  if (!urgent.length) {
    wxStrip.hidden = true;
    wxChips.innerHTML = '';
    wxExtra.hidden = true;
    document.body.style.setProperty('--wx-h', '0px');
    return;
  }
  const shown = urgent.slice(0, wxCap());
  const extra = urgent.length - shown.length;
  wxChips.innerHTML =
    shown
      .map((a) => {
        const p = a.props;
        const kind = HCAlerts.alertKind(p);
        const end = HCAlerts.alertEnd(p);
        const left = Number.isFinite(end) ? HCAlerts.untilText(end) : '';
        const tip = `${p.event} — ${HCAlerts.dmaLabel(a, 8)}${Number.isFinite(end) ? ` — until ${HCAlerts.endLabel(end)}` : ''}`;
        return `<a class="wx-chip ${kind}" href="weather.html" title="${esc(tip)}">
          <span class="k">${kind === 'warning' ? '<i class="bang" aria-hidden="true">!</i>' : ''}${kind}</span>
          <span class="e">${esc(p.event)}</span>
          <span class="a">${esc(HCAlerts.dmaLabel(a, 2))}${left ? ` · ${left}` : ''}</span>
        </a>`;
      })
      .join('');
  wxExtra.hidden = extra <= 0;
  wxExtra.textContent = extra > 0 ? `+${extra} more ↗` : '';
  wxStrip.hidden = false;
  // Panels cap their height against the viewport; tell them the strip exists.
  requestAnimationFrame(() => document.body.style.setProperty('--wx-h', `${wxStrip.offsetHeight}px`));
}

async function loadWx() {
  try {
    state.wxAlerts = await HCAlerts.fetchDmaAlerts();
    renderWxStrip(state.wxAlerts);
  } catch (err) {
    console.error('weather alerts failed', err);
  }
}

window.addEventListener('resize', () => {
  if (state.wxAlerts.length) renderWxStrip(state.wxAlerts);
});

/* ---------------- interactions ---------------- */
$('#type-chips').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-filter]');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  document.querySelectorAll('#type-chips .chip').forEach((c) => c.classList.toggle('active', c === btn));
  renderCalls();
});

$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderCalls();
});

const scannerBody = $('#scanner-body');
const toggle = $('#scanner-toggle');
const setScanner = (hidden) => {
  scannerBody.classList.toggle('collapsed', hidden);
  toggle.textContent = hidden ? 'show' : 'hide';
  toggle.classList.toggle('active', !hidden);
  localStorage.setItem(SCANNER_HIDDEN, String(hidden));
};
setScanner(localStorage.getItem(SCANNER_HIDDEN) === 'true');
toggle.addEventListener('click', () => setScanner(!scannerBody.classList.contains('collapsed')));

// Live audio: Broadcastify retired third-party embeds in 2025 and its web player
// now requires a free account, so nothing playable can be iframed here. When we
// (or a partner feed provider) host an Icecast mount that allows cross-origin
// playback, set it below — the native <audio> element replaces the notice and
// visitors listen with no account, no embed key, no iframe.
const STREAM_URL = '';
if (STREAM_URL) {
  const audio = $('#scanner-audio');
  audio.src = STREAM_URL;
  audio.hidden = false;
  $('#scanner-notice').hidden = true;
}

setInterval(() => {
  $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });
}, 1000);
$('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false });

// The block-letter signature has to fit whatever width the grid hands the
// scanner panel (it swings from ~270px to ~830px depending on viewport), and a
// vw-based size clips at the extremes. Measure the art once at a known size and
// scale it to the container. Driven by a ResizeObserver on the panel rather than
// window.resize: the panel width changes with grid breakpoints, and only the
// observed element guarantees a refit after those.
(function fitSignature() {
  const pre = document.querySelector('.signature pre');
  if (!pre) return;
  const box = pre.parentElement;
  let lastWidth = 0;

  const fit = () => {
    const avail = box.clientWidth - 28; // .signature side padding
    if (avail <= 0) return;
    pre.style.fontSize = '100px';
    const raw = pre.scrollWidth;
    pre.style.fontSize = '';
    if (!raw) return;
    const px = Math.min(19, Math.max(7, Math.round(((100 * avail * 0.96) / raw) * 100) / 100));
    pre.style.fontSize = `${px}px`;
  };

  const refit = () => {
    const w = box.clientWidth;
    if (w === lastWidth) return;
    lastWidth = w;
    pre.style.fontSize = '';
    fit();
  };

  fit();
  if (window.ResizeObserver) new ResizeObserver(refit).observe(box);
  else addEventListener('resize', refit);
  if (document.fonts?.ready) document.fonts.ready.then(fit);
})();

load();
setInterval(load, REFRESH_MS);
loadWx();
setInterval(loadWx, WX_REFRESH_MS);
