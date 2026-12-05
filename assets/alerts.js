// Shared NWS alert helpers for the Ops Board and the weather board.
//
// Both pages need the same answer to one question: which active NWS alerts
// actually touch the Chattanooga DMA, and is each one a warning, a watch or an
// advisory? Keeping that in one file means the strip on the main board and the
// map on the weather board can never disagree about the count.
//
// Two things here are load-bearing:
//
// 1. kind comes from the event name, not properties.severity — NWS files a
//    Flood Watch as "Severe", so severity alone cannot tell a watch from a
//    warning.
// 2. County attribution zips properties.geocode.UGC against areaDesc. NWS
//    builds both from the same ordered zone list, so index i is the same place
//    in both arrays (county alerts simply append ", TN"). Substring matching on
//    names cannot tell Franklin County TN from Franklin AL, and it happily
//    matched alerts a hundred miles outside the market.

(function () {
  const ALERTS_API = 'https://api.weather.gov/alerts/active?area=TN,GA,AL&status=actual';

  // Chattanooga DMA counties, by state. Alert zone codes are alphabetical
  // within a state, which is what makes the name → county match safe.
  const DMA_BY_STATE = {
    TN: new Set([
      'hamilton', 'bradley', 'sequatchie', 'marion', 'grundy', 'franklin', 'bledsoe',
      'meigs', 'rhea', 'polk', 'mcminn', 'coffee', 'warren', 'van buren', 'cumberland', 'white',
    ]),
    GA: new Set(['catoosa', 'walker', 'dade', 'whitfield', 'murray', 'chattooga', 'gordon']),
    AL: new Set(['jackson', 'dekalb']),
  };

  // The same counties as NWS *county* zone codes (TNC065 = Hamilton). County
  // zoned products — warnings, advisories — carry these and are exact.
  const DMA_UGC = new Set([
    'TNC065', 'TNC011', 'TNC153', 'TNC115', 'TNC061', 'TNC051', 'TNC007', 'TNC121',
    'TNC143', 'TNC139', 'TNC107', 'TNC031', 'TNC177', 'TNC175', 'TNC035', 'TNC185',
    'GAC047', 'GAC295', 'GAC083', 'GAC313', 'GAC213', 'GAC055', 'GAC129',
    'ALC071', 'ALC049',
  ]);

  const KIND_RANK = { warning: 0, watch: 1, advisory: 2, statement: 3 };
  const KIND_LABEL = { warning: 'warning', watch: 'watch', advisory: 'advisory', statement: 'statement' };

  function alertKind(p) {
    const e = (p.event || '').toLowerCase();
    if (e.includes('warning')) return 'warning';
    if (e.includes('watch')) return 'watch';
    if (e.includes('advisory')) return 'advisory';
    return 'statement';
  }

  function alertPairs(p) {
    const ugc = (p.geocode && p.geocode.UGC) || [];
    const names = (p.areaDesc || '').split(';').map((s) => s.trim()).filter(Boolean);
    const aligned = ugc.length === names.length;
    return ugc.map((code, i) => ({
      code,
      state: code.slice(0, 2),
      county: code[2] === 'C',
      name: (aligned ? names[i] : '').replace(/,\s*[A-Z]{2}$/, ''),
      url: `https://api.weather.gov/zones/${code[2] === 'C' ? 'county' : 'forecast'}/${code}`,
    }));
  }

  // The zones of this alert that fall inside the DMA.
  function dmaHits(p) {
    const hits = [];
    for (const z of alertPairs(p)) {
      const countyNames = DMA_BY_STATE[z.state];
      if (!countyNames) continue;
      if ((z.county && DMA_UGC.has(z.code)) || (z.name && countyNames.has(z.name.toLowerCase()))) {
        hits.push(z);
      }
    }
    return hits;
  }

  const alertEnd = (p) => Date.parse(p.ends || p.expires || '');

  function untilText(ms) {
    if (!Number.isFinite(ms)) return '';
    const d = ms - Date.now();
    if (d <= 0) return 'ending now';
    let h = Math.floor(d / 3.6e6);
    let m = Math.round((d % 3.6e6) / 60_000);
    if (m === 60) { h += 1; m = 0; }     // never print "3h 60m"
    if (!h) return `${m}m`;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  const endLabel = (ms) =>
    Number.isFinite(ms)
      ? new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : '';

  // Active alerts touching the DMA, warnings first, then by expiry.
  async function fetchDmaAlerts() {
    const res = await fetch(ALERTS_API, { headers: { Accept: 'application/geo+json' }, cache: 'no-store' });
    if (!res.ok) throw new Error(`alerts ${res.status}`);
    const data = await res.json();
    const seen = new Set();
    return (data.features || [])
      .map((f) => ({ feature: f, props: f.properties, hits: dmaHits(f.properties) }))
      .filter((a) => a.hits.length)
      .filter((a) => {
        const p = a.props;
        const key = `${p.event}|${p.ends || p.expires}|${p.areaDesc}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => {
        const ka = alertKind(a.props);
        const kb = alertKind(b.props);
        if (KIND_RANK[ka] !== KIND_RANK[kb]) return KIND_RANK[ka] - KIND_RANK[kb];
        return (alertEnd(a.props) || 0) - (alertEnd(b.props) || 0);
      });
  }

  // "Hamilton, Bradley +3" — the DMA counties in this alert, not the whole area.
  function dmaLabel(a, max = 3) {
    const names = [...new Set((a.hits || []).map((h) => h.name).filter(Boolean))];
    if (!names.length) return 'in region';
    const head = names.slice(0, max).join(', ');
    return names.length > max ? `${head} +${names.length - max}` : head;
  }

  window.HCAlerts = {
    ALERTS_API,
    DMA_BY_STATE,
    DMA_UGC,
    KIND_RANK,
    KIND_LABEL,
    alertKind,
    alertPairs,
    dmaHits,
    alertEnd,
    untilText,
    endLabel,
    fetchDmaAlerts,
    dmaLabel,
  };
})();
