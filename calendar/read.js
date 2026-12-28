/* read.js — turns each official source into dates and numbers. No fetching here, so every rule can be tested on saved copies.
   House rule: if a page does not say exactly what we expect, return nothing. An empty box is safe; a wrong number is not. */
'use strict';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const p2 = n => String(n).padStart(2, '0');
const monthNo = w => MONTHS.findIndex(m => m.slice(0, 3).toLowerCase() === String(w).slice(0, 3).toLowerCase()) + 1;
/* A city's clock time to a real moment, summer time included. */
const clocks = {}, known = new Map();
function clock(zone, day, time) {
  const ny = clocks[zone] = clocks[zone] || new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const id = zone + day + time, had = known.get(id); if (had !== undefined) return had;
  const want = Date.parse(`${day}T${time}:00Z`); let t = want;
  for (let i = 0; i < 2; i++) { const o = {}; ny.formatToParts(t).forEach(x => { o[x.type] = +x.value; }); t += want - Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute); }
  if (known.size > 8000) known.clear();
  known.set(id, t); return t;
}
const newYork = (day, time) => clock('America/New_York', day, time);
const clock24 = s => { const m = /^(\d{1,2}):(\d{2})\s*([ap])\.?m/i.exec(String(s).trim()); return m ? p2(+m[1] % 12 + (m[3].toLowerCase() === 'p' ? 12 : 0)) + ':' + m[2] : null; };
/* A period is '2026-11' or '2026-Q4'. */
function period(s) {
  let m = /^\s*([A-Z][a-z]+) (\d{4})\s*$/.exec(s); if (m && monthNo(m[1])) return `${m[2]}-${p2(monthNo(m[1]))}`;
  m = /^\s*(First|Second|Third|Fourth|1st|2nd|3rd|4th) (?:Quarter|Qtr) (\d{4})\s*$/i.exec(s); if (m) return `${m[2]}-Q${{ f: m[1][1].toLowerCase() === 'i' ? 1 : 4, s: 2, t: 3 }[m[1][0].toLowerCase()] || +m[1][0]}`;
  m = /^\s*Q(\d) (\d{4})\s*$/.exec(s); return m ? `${m[2]}-Q${m[1]}` : null;
}
function back(p, n = 1) { const q = /^(\d{4})-Q(\d)$/.exec(p), m = /^(\d{4})-(\d\d)$/.exec(p), size = q ? 4 : 12, i = q ? q[1] * 4 + +q[2] - 1 - n : m[1] * 12 + +m[2] - 1 - n; return q ? `${Math.floor(i / size)}-Q${i % size + 1}` : `${Math.floor(i / size)}-${p2(i % size + 1)}`; }
const periodName = p => /Q/.test(p) ? `${p.slice(5)} ${p.slice(0, 4)}` : `${MONTHS[+p.slice(5) - 1]} ${p.slice(0, 4)}`;
const text = h => String(h).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&ndash;|&#8211;/g, '-').replace(/\s+/g, ' ').trim();
const fixed = (x, d) => { const s = (Math.sign(x) * Math.round(Number((Math.abs(x) * 10 ** d).toPrecision(12))) / 10 ** d).toFixed(d); return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; };

/* ---- Bureau of Labor Statistics: index numbers in, the changes traders read out ---- */
function bls(json) {
  if (json.status !== 'REQUEST_SUCCEEDED') throw new Error('BLS said ' + json.status);
  const out = {};
  json.Results.series.forEach(s => { const m = out[s.seriesID] = {}; s.data.forEach(d => { if (/^M(0[1-9]|1[0-2])$/.test(d.period) && /^-?\d+(\.\d+)?$/.test(d.value)) m[`${d.year}-${d.period.slice(1)}`] = +d.value; }); });
  return out;
}
/* A missing month gives nothing, never a guess: October 2025 was never collected, for example. */
const change = (s, p, n) => s && s[p] != null && s[back(p, n)] != null ? fixed((s[p] / s[back(p, n)] - 1) * 100, 1) + '%' : null;
const rise = (s, p) => s && s[p] != null && s[back(p)] != null ? fixed(s[p] - s[back(p)], 0) + 'K' : null;
const level = (s, p, f) => s && s[p] != null ? f(s[p]) : null;

/* ---- Census Bureau ---- */
function censusDates(html) {
  const out = []; let m; const row = /<td[^>]*>((?:(?!<\/?td)[\s\S])*)<\/td>\s*<td[^>]*>\s*([A-Z][a-z]+ \d{1,2}, \d{4})\s*<\/td>\s*<td[^>]*>\s*(\d{1,2}:\d{2} [AP]M)\s*<\/td>\s*<td[^>]*>((?:(?!<\/?td)[\s\S])*)<\/td>/g;
  while ((m = row.exec(html))) { const d = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(m[2]); out.push({ name: text(m[1]), t: newYork(`${d[3]}-${p2(monthNo(d[1]))}-${p2(d[2])}`, clock24(m[3])), per: period(text(m[4])) }); }
  if (out.length < 30) throw new Error('Census timetable looks wrong: ' + out.length + ' rows');
  return out;
}
const items = xml => (xml.match(/<item[\s>][\s\S]*?<\/item>/g) || []).map(b => { const g = t => { const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(b); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : ''; }; return { raw: b, id: g('guid'), title: text(g('title')), link: g('link'), at: Date.parse(g('pubDate')), html: g('description') }; });
/* Each Census item ends "November 2026: -1.6° % Change / October 2026 (r): +0.1° % Change". */
function censusNumbers(xml) {
  const out = {};
  items(xml).forEach(i => {
    const lines = [...i.html.matchAll(/<br>\s*([^:<]+?)(?: \(r\))?:\s*([+-]?\d[\d.]*)[°*]*\s*(% Change[^<]*)/g)].map(m => [period(m[1]), fixed(+m[2], 1) + '%']).filter(x => x[0]);
    const say = text(i.html), per = lines.length ? lines[0][0] : null, o = out[i.id] = { at: i.at, per, link: i.link, change: Object.fromEntries(lines), level: {} };
    if (!per) return;
    if (i.id === 'adv_intl_trade') { const m = /deficit in goods\b.*?\$([\d.]+) billion in ([A-Z][a-z]+),? (?:up |down )?from \$([\d.]+) billion in ([A-Z][a-z]+)/.exec(say); if (m && monthNo(m[2]) === +per.slice(5) && monthNo(m[4]) === +back(per).slice(5)) { o.level[per] = `-${m[1]}B`; o.level[back(per)] = `-${m[3]}B`; } }
    if (i.id === 'home_sales' || i.id === 'housing_starts') { const a = /annual rate of ([\d,]+)\./.exec(say), b = /the revised ([A-Z][a-z]+ \d{4}) estimate of ([\d,]+)/.exec(say), k = s => { const n = +s.replace(/,/g, ''); return n >= 1e6 ? fixed(n / 1e6, 2) + 'M' : Math.round(n / 1e3) + 'K'; }; if (a && b && period(b[1]) === back(per)) { o.level[per] = k(a[1]); o.level[back(per)] = k(b[2]); } }
  });
  return out;
}

/* ---- Bureau of Economic Analysis ---- */
function beaDates(json, name) { const d = json[name] && json[name].release_dates; if (!Array.isArray(d) || !d.length) throw new Error('BEA timetable has no ' + name); return [...new Set(d.map(Date.parse))].sort((a, b) => a - b); }
function beaNumbers(xml) {
  return items(xml).map(i => {
    const now = /<current>\s*<infoDate>([^<]*)<\/infoDate>\s*<percentChange>([^<]*)</.exec(i.raw), old = /<previous>\s*<infoDate>([^<]*)<\/infoDate>\s*<percentChange>([^<]*)</.exec(i.raw), pct = s => /^[+-]?\d+(\.\d+)?%?$/.test(s.trim()) ? fixed(parseFloat(s), 1) + '%' : null, money = s => { const m = /^(-?)\$([\d.]+) billion$/.exec(s.trim()); return m ? `${m[1]}${m[2]}B` : null; }, val = s => pct(s) || money(s);
    return { kind: (/<item name="([^"]+)"/.exec(i.raw) || [])[1], title: i.title, link: i.link, at: Date.parse((/<pubDate>([^<]+)</.exec(i.raw) || [])[1]), per: now && period(now[1]), val: now && val(now[2]), prevPer: old && period(old[1]), prevVal: old && val(old[2]) };
  });
}
/* The press release carries a small table: month names, then one row per measure. */
function pceTable(html, per) {
  const s = text(html), head = /\[Percent change from preceding month\]\s*((?:[A-Z][a-z]+\.? ){2,8})/.exec(s); if (!head) return {};
  const cols = head[1].trim().split(' ').filter(w => monthNo(w)), out = {};
  if (cols.length < 2 || monthNo(cols[cols.length - 1]) !== +per.slice(5) || monthNo(cols[cols.length - 2]) !== +back(per).slice(5)) return {};
  [['spend', 'Current-dollar PCE'], ['pce', 'PCE price index'], ['core', 'PCE price index excluding food and energy']].forEach(([k, name]) => { const m = new RegExp(name.replace(/-/g, '\\-') + `((?: -?\\d+\\.\\d){${cols.length}})(?! -?\\d+\\.\\d)`).exec(s); if (m) { const v = m[1].trim().split(' '); out[k] = { [per]: v[v.length - 1] + '%', [back(per)]: v[v.length - 2] + '%' }; } });
  return out;
}

/* ---- Federal Reserve ---- */
function fomcDays(html, year) {
  const s = text(html), i = s.indexOf(`${year} FOMC Meetings`); if (i < 0) return [];
  const e = s.indexOf(`${year - 1} FOMC Meetings`, i), part = s.slice(i, e > 0 ? e : i + 4000).split('Note:')[0], out = [], re = /\b(January|February|March|April|May|June|July|August|September|October|November|December)(?:\/[A-Z][a-z]+)? (\d{1,2})-(?:([A-Z][a-z]+) )?(\d{1,2})\b/g; let m;
  while ((m = re.exec(part))) { const mo = m[3] ? monthNo(m[3]) : +m[4] < +m[2] ? monthNo(m[1]) + 1 : monthNo(m[1]); if (mo) out.push(`${year}-${p2(mo)}-${p2(m[4])}`); }
  return [...new Set(out)].sort();
}
function fedEvents(json) {
  const out = [];
  json.events.forEach(e => { const tm = clock24(e.time || ''); if (!/^\d{4}-\d\d$/.test(e.month || '') || !tm) return; String(e.days || '').split(',').forEach(d => { d = d.trim(); if (/^\d{1,2}$/.test(d)) out.push({ t: newYork(`${e.month}-${p2(d)}`, tm), type: e.type, title: text(text(e.title || '')), about: text(text(e.description || '')) }); }); });
  if (!out.length) throw new Error('The Fed calendar is empty');
  return out;
}
/* "to raise the target range for the federal funds rate by 1/4 percentage point to 4 to 4-1/4 percent" gives 4.00–4.25%. */
function fedRate(html) {
  const num = s => { const m = /^(\d+)(?:-(\d)\/(\d))?$/.exec(s) || /^()(\d)\/(\d)$/.exec(s); return m ? +(m[1] || 0) + (m[2] ? m[2] / m[3] : 0) : NaN; };
  const m = /target range for the federal funds rate (?:by [\d\/-]+ percentage points? )?(?:to|at) ([\d\/-]+) to ([\d\/-]+) percent/.exec(text(html).replace(/[‑–]/g, '-')); if (!m) return null;
  const a = num(m[1]), b = num(m[2]); return b > a && b - a <= 0.5 && b < 25 ? `${a.toFixed(2)}–${b.toFixed(2)}%` : null;
}
/* Two surveys only announce their next date, in a sentence. */
function nextMichigan(html) { const m = /Next data release: \w+, ([A-Z][a-z]+) (\d{1,2}), (\d{4}) for .{3,60}? at (\d{1,2})(?::(\d\d))? ?([ap])m ET/i.exec(text(html)); return m && monthNo(m[1]) ? newYork(`${m[3]}-${p2(monthNo(m[1]))}-${p2(m[2])}`, clock24(`${m[4]}:${m[5] || '00'} ${m[6]}m`)) : null; }
/* This one leaves out the year, so it is the first such date from last week onwards. */
function nextConfidence(html, now) { const m = /The next release is (\w+), ([A-Z][a-z]+) (\d{1,2})(?:st|nd|rd|th)? at (\d{1,2})(?::(\d\d))? ?([AP])M ET/i.exec(text(html)); if (!m || !monthNo(m[2])) return null; const y = new Date(now).getUTCFullYear(); for (const k of [y, y + 1]) { const d = `${k}-${p2(monthNo(m[2]))}-${p2(m[3])}`, t = newYork(d, clock24(`${m[4]}:${m[5] || '00'} ${m[6]}M`)); if (t > now - 7 * 864e5) return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'America/New_York' }).format(t) === m[1] ? t : null; } return null; }
module.exports = { clock, monthNo, nextMichigan, nextConfidence, newYork, clock24, period, back, periodName, text, fixed, bls, change, rise, level, censusDates, censusNumbers, items, beaDates, beaNumbers, pceTable, fomcDays, fedEvents, fedRate };
