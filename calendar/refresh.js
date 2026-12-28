/* refresh.js — keeps the official news list up to date without pestering the publishers.
   - Nothing is fetched unless somebody asks for the list.
   - Calm times: each source every 30 minutes to a day. In the 90 minutes after a release: every minute, until the number is in.
   - Never more than three requests at once to the same publisher.
   - A source that fails, or sends something we do not recognise, never replaces its last good copy.
   - The good copies are saved, so a server that slept or restarted starts from them. */
'use strict';
const crypto = require('crypto'), zlib = require('zlib');
const { build, READ, SERIES } = require('./collect.js'), R = require('./read.js'), EU = require('./europe.js');
const MIN = 60e3, HOUR = 36e5, DAY = 864e5, HOT = 90 * MIN;
const AGENT = 'TheTraderHub/1.0 (+https://thetraderhub.co.uk)';
const FED = 'https://www.federalreserve.gov/', CENSUS = 'https://www.census.gov/economic-indicators/';
const SOURCES = {
  bls:       { url: 'https://api.bls.gov/publicAPI/v2/timeseries/data/', every: 6 * HOUR, hot: 4 * MIN, name: 'US jobs and price numbers' },
  censusRss: { url: CENSUS + 'indicator.xml', every: 30 * MIN, hot: MIN, name: 'Census Bureau numbers' },
  beaRss:    { url: 'https://www.bea.gov/rss/rss.xml', every: 30 * MIN, hot: MIN, name: 'Economic Analysis numbers' },
  fedRss:    { url: FED + 'feeds/press_monetary.xml', every: 30 * MIN, hot: MIN, name: 'Fed interest rate number' },
  census:    { url: CENSUS + 'calendar-listview.html', every: 6 * HOUR, name: 'Census Bureau dates' },
  census0:   { url: now => `${CENSUS}calendar-listview-${new Date(now - 10 * DAY).getUTCFullYear()}.html`, every: DAY, quiet: true },      // missing for most of the year, and only needed around New Year: build() decides
  bea:       { url: 'https://apps.bea.gov/API/signup/release_dates.json', every: 6 * HOUR, name: 'Economic Analysis dates' },
  fomc:      { url: FED + 'monetarypolicy/fomccalendars.htm', every: 6 * HOUR, name: 'Fed meeting dates' },
  fed:       { url: FED + 'json/calendar.json', every: 6 * HOUR, name: 'Fed speeches' },
  michigan:  { url: 'https://www.sca.isr.umich.edu/', every: 12 * HOUR, name: 'Consumer Sentiment (Michigan) date' },
  confidence: { url: 'https://www.conference-board.org/topics/consumer-confidence/', every: 12 * HOUR, name: 'Consumer Confidence date' },
  ...EU.SOURCES,
};
const BLS_A_DAY = 20;      // they allow 25 a day without a key
const RETRY = 5 * MIN;
const urlOf = (k, t) => { const u = SOURCES[k].url; return typeof u === 'function' ? u(t) : u; };      // null = not needed today
const empty = () => ({ raw: {}, at: {}, tried: {}, err: {}, links: {}, days: { michigan: [], confidence: [] }, bls: { day: '', n: 0 } });
const hash = s => crypto.createHash('sha1').update(s).digest('hex');

function createNews({ store, get = fetch, now = Date.now, log = console, wait = 12e3 }) {
  let st = null, list = null, busy = null, saved = '', opening = null, built = 0;

  async function open() {
    if (st) return;
    let kept = null;
    try { const b = await store.load(); if (b) kept = JSON.parse(zlib.gunzipSync(b).toString('utf8')); } catch (e) { log.warn('[News] No saved copy to start from: ' + e.message); }
    st = { ...empty(), ...(kept || {}) };
    if (kept) list = build(view(), now());
  }
  const view = () => ({ raw: st.raw, links: st.links, days: st.days, late: Object.entries(SOURCES).filter(([k, s]) => !s.quiet && st.err[k] && st.raw[k] && now() - (st.at[k] || 0) > Math.max(3 * HOUR, 2 * s.every)).map(([, s]) => s.name) });
  /* Which sources owe us a number that should be out by now? */
  function owing() { const t = now(), out = new Map(); (list ? list.economicCalendar : []).forEach(e => { const at = Date.parse(e.time.replace(' ', 'T') + 'Z'); if (e.from && e.actual == null && at <= t && t < at + DAY && out.get(e.from) !== 'hot') out.set(e.from, t < at + HOT ? 'hot' : 'late'); }); return out; }
  function due() {
    const t = now(), owe = owing(), day = new Date(t).toISOString().slice(0, 10);
    return Object.keys(SOURCES).filter(k => {
      if (!urlOf(k, t)) return false;
      if (k === 'bls' && st.bls.day === day && st.bls.n >= BLS_A_DAY) return false;
      const s = SOURCES[k], gap = owe.get(k) === 'hot' ? s.hot : st.err[k] ? (k === 'bls' ? 30 * MIN : s.quiet ? HOUR : Math.min(RETRY, s.every)) : owe.has(k) ? Math.min(30 * MIN, s.every) : s.every;
      return t - (st.tried[k] || 0) >= gap;
    });
  }
  async function ask(url, o = {}) {
    const r = await get(url, { ...o, headers: { 'user-agent': AGENT, ...(o.headers || {}) }, signal: AbortSignal.timeout(wait) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = await r.text(); if (t.length > 4e6) throw new Error('far too big'); return t;
  }
  async function one(k) {
    const s = SOURCES[k], t = now(); st.tried[k] = t;
    try {
      let o = {};
      if (k === 'bls') {
        const day = new Date(t).toISOString().slice(0, 10), y = new Date(t).getUTCFullYear(); st.bls = { day, n: st.bls.day === day ? st.bls.n + 1 : 1 };
        o = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seriesid: Object.values(SERIES), startyear: String(y - 2), endyear: String(y) }) };
      }
      const page = await ask(urlOf(k, t), o), text = s.trim ? s.trim(page) : page, got = READ[k](text, t);
      st.raw[k] = text; st.at[k] = t; delete st.err[k];
      if (st.days[k]) st.days[k] = [...new Set([...st.days[k], got])].filter(d => d > t - 14 * DAY);
    } catch (e) { if (!s.quiet && !st.err[k]) log.warn(`[News] ${k}: ${e.message}`); st.err[k] = String(e.message).slice(0, 120); }
  }
  /* The Fed's rate and the Core PCE number sit on a page the feed points to. Fetched once for each new link. */
  async function follow() {
    const want = [];
    try { READ.fedRss(st.raw.fedRss).forEach((l, i) => want.push(['fomc' + i, l.link, x => R.fedRate(x)])); } catch { /* reported by build() */ }
    EU.FOLLOW.last(st.raw).forEach((x, i) => want.push(['ecb' + i, x.link, EU.FOLLOW.good, EU.FOLLOW.trim]));
    try { const p = READ.beaRss(st.raw.beaRss).filter(i => i.kind === 'Personal Income and Outlays' && i.per).sort((a, b) => b.at - a.at)[0]; if (p && /^https:\/\/www\.bea\.gov\//.test(p.link)) want.push(['pce', p.link, x => R.pceTable(x, p.per).core]); } catch { /* same */ }
    await Promise.all(want.filter(([k, l]) => st.links[k] !== l && now() - (st.tried[k + l] || 0) >= MIN).map(async ([k, l, good, trim]) => {
      st.tried[k + l] = now();
      try { const x = await ask(l); if (!good(x)) throw new Error('the number is not where it should be'); st.raw[k] = trim ? trim(x) : x; st.links[k] = l; delete st.tried[k + l]; } catch (e) { log.warn(`[News] ${k}: ${e.message}`); }
    }));
  }
  function refresh() {
    if (busy) return busy;
    const keys = due(); if (!keys.length && list) { if (now() - built >= 15e3) { list = build(view(), now()); built = now(); } return null; }
    busy = (async () => {
      const hosts = {}; keys.forEach(k => { const h = new URL(urlOf(k, now())).host; (hosts[h] = hosts[h] || []).push(k); });
      await Promise.all(Object.values(hosts).flatMap(q => [0, 1, 2].map(async () => { while (q.length) await one(q.shift()); }))); await follow();
      list = build(view(), now()); built = now();
      const id = hash(JSON.stringify([st.raw, st.links, st.days, st.bls]));
      if (id !== saved) { saved = id; Promise.resolve().then(() => store.save(zlib.gzipSync(JSON.stringify(st), { level: 9 }))).catch(e => { saved = ''; log.warn('[News] Could not save a copy: ' + e.message); }); }
    })().finally(() => { busy = null; });
    return busy;
  }
  return {
    /* Answers from what we have after four seconds at most; only the very first ask ever waits longer. */
    async read() {
      await (opening = opening || open());
      const job = refresh();
      if (job) await (list ? Promise.race([job, new Promise(r => setTimeout(r, 4000))]) : job);
      return { ...list, fetchedAt: new Date(Math.max(0, ...['censusRss', 'beaRss', 'fedRss', 'bls'].map(k => st.at[k] || 0)) || now()).toISOString() };
    },
    state: () => st,
  };
}

/* One small record, closed to every browser by firestore.rules. */
function firestoreStore() {
  const ref = () => require('../utils/firebase').getDb().collection('siteCache').doc('news');
  return {
    async load() { const s = await ref().get(); return s.exists ? Buffer.from(s.data().z) : null; },
    async save(z) { if (z.length > 9e5) throw new Error('too big to save: ' + z.length); await ref().set({ z, at: Date.now() }); },
  };
}
module.exports = { createNews, firestoreStore, SOURCES };
