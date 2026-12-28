// The official news list, on saved copies of the real sources (28 Dec 2026). Run: node test/news.test.js   (nothing leaves this computer)
const a = require('assert'), fs = require('fs'), path = require('path'), zlib = require('zlib'), R = require('../calendar/read.js'), D = require('../calendar/dates.js'), { build: make, SERIES } = require('../calendar/collect.js'), { createNews, SOURCES } = require('../calendar/refresh.js');
const SAVED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'news-samples.json.gz')))), S = SAVED.raw, build = (raw, now) => make({ ...SAVED, raw }, now);
const MIN = 60e3, HOUR = 36e5; let n = 0; const ok = (name, f) => { f(); n++; console.log('ok  ' + name); };
const NOW = Date.parse('2026-12-28T10:30:00Z'), at = s => Date.parse(s), all = build(S, NOW), rows = all.economicCalendar;
const row = (name, day, list = rows, cur = 'USD') => list.find(e => e.currency === cur && e.event === name && e.time.startsWith(day));
/* The same sources as they would look after the December jobs report: 100 (thousand) more jobs, 4.2%. */
const later = f => { const j = JSON.parse(S.bls); j.Results.series.forEach(s => { const v = f[s.seriesID]; if (v) s.data.unshift({ year: '2026', period: 'M12', value: v, footnotes: [{}] }); }); return { ...S, bls: JSON.stringify(j) }; };

ok('numbers match the agencies\' own reports, read by eye on 28 Dec 2026', () => {
  const b = R.bls(JSON.parse(S.bls)), s = k => b[SERIES[k]], p = '2026-11';
  a.equal(R.rise(s('jobs'), p), '-6K'); a.equal(s('rate')[p], 4); a.equal(R.change(s('cpi'), p, 1), '-0.1%'); a.equal(R.change(s('core'), p, 1), '0.2%'); a.equal(R.change(s('cpiY'), p, 12), '3.7%'); a.equal(R.change(s('coreY'), p, 12), '2.9%'); a.equal(R.change(s('ppi'), p, 1), '-0.1%');
  /* the whole table in the CPI report, June to November */
  a.deepEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map(m => R.change(s('cpi'), m, 1)), ['-0.4%', '0.1%', '0.4%', '0.6%', '0.4%', '-0.1%']);
  a.equal(R.change(s('ppi'), '2026-10', 1), '0.1%'); a.equal(R.change(s('ppi'), '2026-09', 1), '1.4%');
  const e = row('Core PCE Price Index m/m', '2026-12-23'); a.deepEqual([e.actual, e.previous, e.covers], ['0.2%', '0.3%', 'November 2026']);
  a.equal(row('Durable Goods Orders m/m', '2026-12-23').actual, '-1.6%'); a.equal(row('New Home Sales', '2026-12-23').actual, '562K'); a.equal(row('GDP, yearly pace', '2026-12-23').actual, '4.3%');
});
ok('a month that was never collected gives nothing, not a guess', () => { const b = R.bls(JSON.parse(S.bls)); a.equal(R.change(b[SERIES.cpiY], '2026-10', 12), null); a.equal(R.change(b[SERIES.cpi], '2025-11', 1), null); });
ok('nothing that is still to come has a result', () => a.deepEqual(rows.filter(e => at(e.time.replace(' ', 'T') + 'Z') > NOW && e.actual != null), []));
ok('last time is filled in for the next big ones', () => { a.equal(row('Non-Farm Employment Change', '2027-01-08').previous, '-6K'); a.equal(row('JOLTS Job Openings', '2027-01-05').previous, '7.74M'); a.equal(row('Goods Trade Balance', '2026-12-28').previous, '-149.5B'); a.equal(row('Trade Balance', '2027-01-07').previous, '-120.3B'); a.equal(row('Federal Funds Rate', '2027-01-27').previous, '4.00–4.25%'); a.equal(row('Retail Sales m/m', '2027-01-15').previous, '0.0%'); a.equal(row('CPI y/y', '2027-01-13').previous, '3.7%'); });
ok('a result appears once it is published, and not before', () => {
  const got = later({ [SERIES.jobs]: '159309', [SERIES.rate]: '4.2' }), t = at('2027-01-08T13:30:00Z');
  const f = (g, now) => { const l = build(g, now).economicCalendar; return ['Non-Farm Employment Change', 'Unemployment Rate'].map(x => row(x, '2027-01-08', l)).map(e => [e.actual, e.previous]); };
  a.deepEqual(f(got, t + 60e3), [['100K', '-6K'], ['4.2%', '4.0%']]);
  a.deepEqual(f(got, t - 60e3), [[null, '-6K'], [null, '4.0%']]);
  a.deepEqual(f(S, t + 60e3), [[null, '-6K'], [null, '4.0%']]);      // out, but their site has not caught up: say nothing
});
ok('an old report is never passed off as the new one', () => { const l = build(S, at('2026-12-28T13:31:00Z')).economicCalendar; a.equal(row('Goods Trade Balance', '2026-12-28', l).actual, null); const g = build(S, at('2027-01-28T13:31:00Z')).economicCalendar; ['GDP, yearly pace', 'Core PCE Price Index m/m'].forEach(x => a.equal(row(x, '2027-01-28', g).actual, null)); const z = build(S, at('2027-01-27T19:01:00Z')).economicCalendar; a.equal(row('Federal Funds Rate', '2027-01-27', z).actual, null); a.equal(row('Federal Funds Rate', '2027-01-27', z).previous, null); });
ok('a new goods trade figure is read from the Census wording', () => { const x = S.censusRss.replace(/The advance international trade deficit in goods increased to \$149\.5 billion in October from \$135\.1 billion in September/, 'The advance international trade deficit in goods decreased to $140.2 billion in November from $149.9 billion in October').replace(/October 2026: 10\.7° % Change<br>September 2026: 2\.2°/, 'November 2026: -6.5° % Change<br>October 2026 (r): 10.9°').replace(/(adv_intl_trade<\/guid>\s*<pubDate>)[^<]+/, '$1Mon, 28 Dec 2026 08:30:00 -0500'); const e = row('Goods Trade Balance', '2026-12-28', build({ ...S, censusRss: x }, at('2026-12-28T13:31:00Z')).economicCalendar); a.deepEqual([e.actual, e.previous], ['-140.2B', '-149.9B']); });
ok('Fed rate wording', () => { const f = s => R.fedRate('<p>' + s + '</p>'); a.equal(R.fedRate(S.fomc0), '4.00–4.25%'); a.equal(f('decided to maintain the target range for the federal funds rate at 4 to 4-1/4 percent'), '4.00–4.25%'); a.equal(f('decided to lower the target range for the federal funds rate by 1/2 percentage point to 3-1/2 to 3-3/4 percent'), '3.50–3.75%'); a.equal(f('the target range for the federal funds rate at 0 to 1/4 percent'), '0.00–0.25%'); a.equal(f('rates stay where they are'), null); });
ok('Fed meetings for 2027, straight from the Fed page', () => a.deepEqual(R.fomcDays(S.fomc, 2027), ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17']));
ok('Fed minutes land on Wednesday 30 December, 2pm New York', () => { a.equal(row('FOMC Meeting Minutes', '2026-12-30').time, '2026-12-30 19:00:00'); const f = R.fedEvents(JSON.parse(S.fed.replace(/^\uFEFF/, ''))).find(e => /Minutes/.test(e.title) && e.t > NOW); a.equal(new Date(f.t).toISOString(), '2026-12-30T19:00:00.000Z'); });
ok('New York times are right either side of the clock change', () => { const z = (d, t) => new Date(R.newYork(d, t)).toISOString().slice(11, 16); a.equal(z('2027-03-12', '08:30'), '13:30'); a.equal(z('2027-03-16', '08:30'), '12:30'); a.equal(z('2027-11-05', '08:30'), '12:30'); a.equal(z('2027-11-10', '08:30'), '13:30'); });
ok('dates copied by hand agree with the other official timetables', () => {
  const fed = R.fedEvents(JSON.parse(S.fed.replace(/^\uFEFF/, ''))), set = (re, y) => fed.filter(e => re.test(e.title)).map(e => new Date(e.t).toISOString().slice(0, 10)).filter(d => d.startsWith(y)).sort(), mine = k => D.BY_MONTH[2027][k].map((d, i) => `2027-${String(i + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  const ip = set(/G\.17/, '2027'), cc = set(/G\.19/, '2027'); a.ok(ip.length >= 10 && ip.every(d => mine('industry').includes(d)), 'factory output'); a.ok(cc.length >= 10 && cc.every(d => mine('credit').includes(d)), 'credit');
});
ok('no date falls on a weekend or a bank holiday', () => { const h = new Set(D.HOLIDAYS), GERMAN = ['ifo', 'zew', 'deCpi', 'deGdp', 'deOrders', 'deMake'], days = [...Object.entries(D.DAYS).filter(([k]) => !GERMAN.includes(k)).flatMap(([, v]) => v), ...Object.values(D.OIL_MOVED), ...Object.values(D.GAS_MOVED)]; Object.values(D.BY_MONTH[2027]).forEach(m => { a.equal(m.length, 12); m.forEach((d, i) => d && days.push(`2027-${String(i + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`)); }); days.forEach(d => a.ok(![0, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()) && !h.has(d), d)); });
ok('no event is listed twice, and every one names its publisher', () => { const k = rows.map(e => e.time + e.currency + e.event); a.equal(new Set(k).size, k.length); a.ok(rows.filter(e => e.impact !== 'none').every(e => e.by && /^https:\/\//.test(e.link))); });
ok('one dead source is named, and the rest still works', () => { const x = build({ ...S, bls: null, censusRss: '<rss/>' }, NOW); a.ok(x.missing.includes('US jobs and price numbers')); a.ok(row('Non-Farm Employment Change', '2027-01-08', x.economicCalendar)); a.equal(row('Non-Farm Employment Change', '2027-01-08', x.economicCalendar).previous, null); a.ok(x.missing.includes('Census Bureau numbers'), 'an empty Census feed must be named'); const y = build({ ...S, fomc: null }, NOW); a.ok(y.missing.includes('Fed meeting dates')); });
ok('a renamed Census report shouts instead of vanishing', () => a.ok(build({ ...S, census: S.census.replace(/Advance Monthly Sales for Retail/g, 'Shop Money') }, NOW).missing.includes('Census Bureau dates')));
ok('the two surveys tell us their own next date', () => { a.equal(row('Consumer Sentiment (Michigan)', '2027-01-08').time, '2027-01-08 15:00:00'); a.equal(row('Consumer Confidence', '2027-01-26').time, '2027-01-26 15:00:00'); a.equal(rows.filter(e => /Michigan/.test(e.event)).length, 1); a.equal(R.nextConfidence('The next release is Tuesday, January 26th at 10 AM ET.', NOW), at('2027-01-26T15:00:00Z')); a.equal(R.nextConfidence('The next release is Monday, January 26th at 10 AM ET.', NOW), null, 'the weekday must fit'); });
ok('hand-copied dates warn before they run out', () => { const m = d => build(S, at(d)).missing; a.ok(!m('2027-11-20T12:00:00Z').some(x => /dates for/.test(x))); a.ok(m('2027-12-05T12:00:00Z').includes('US jobs and price dates for 2028')); a.ok(m('2027-12-05T12:00:00Z').includes('ISM dates')); });

/* ---------- UK and euro area ---------- */
const E = require('../calendar/europe.js'), gb = (n, d, l) => row(n, d, l, 'GBP'), eu = (n, d, l) => row(n, d, l, 'EUR'), HTML = s => '<html><body><p>' + s + '</p></body></html>';
const plus = (k, date, value, releaseDate) => { const j = JSON.parse(S[k]); (/Q/.test(date) ? j.quarters : j.months).push({ date, value, label: date }); j.description.releaseDate = releaseDate + 'T00:00:00.000Z'; return JSON.stringify(j); };
const esPlus = (k, per, vals, updated) => { const j = JSON.parse(S[k]), old = j.dimension.time.category.index, n = Object.keys(old).length, v = {}; vals.forEach((x, i) => { for (let q = 0; q < n; q++) if (j.value[i * n + q] != null) v[i * (n + 1) + q] = j.value[i * n + q]; v[i * (n + 1) + n] = x; }); old[per] = n; j.size[j.size.length - 1] = n + 1; j.value = v; j.updated = updated; return JSON.stringify(j); };
ok('UK numbers match the printed reports, read by eye on 28 Dec 2026', () => {
  const v = (k, p) => E.READ[k](S[k]).v[p], p = '2026-11';
  a.deepEqual([v('onsCpiY', p), v('onsCpiM', p), v('onsCore', p), v('onsServ', p)], [3.6, -0.3, 2.8, 3.7]); a.deepEqual([v('onsGdpM', '2026-10'), v('onsMake', '2026-10'), v('onsShops', p), v('onsShops', '2026-10')], [0, 0.3, 0.3, 0.6]);
  a.deepEqual([v('onsPay', '2026-10'), v('onsPayReg', '2026-10'), v('onsJobless', '2026-09')], [3.3, 3.4, 4.7]); a.equal(E.READ.onsJobless(S.onsJobless).label['2026-09'], '2026 AUG-OCT');
  a.equal(gb('GDP q/q, final count', '2026-12-22').actual, '0.6%'); a.equal(gb('GDP q/q, final count', '2026-12-22').previous, '0.5%'); a.equal(gb('Public Sector Borrowing', '2026-12-22').actual, '8.7B'); a.equal(gb('Goods Trade Balance', '2027-01-15').previous, '-21.5B');
});
ok('euro area numbers match the Eurostat and ECB reports', () => {
  const p = E.READ.esPrices(S.esPrices).v; a.deepEqual([p.TOTAL['2026-11'], p.TOTAL['2026-10'], p.TOT_X_NRG_FOOD['2026-11'], p.TOT_X_NRG_FOOD['2026-10']], [3.7, 4, 2.4, 2.6]);
  a.deepEqual([eu('Goods Trade Balance', '2027-01-15'), eu('Industrial Production m/m', '2027-01-14'), eu('Retail Sales m/m', '2027-01-08'), eu('Unemployment Rate', '2027-01-07'), eu('GDP q/q, first count', '2027-01-29'), eu('Economic Sentiment', '2027-01-08')].map(e => e.previous), ['-18.3B', '0.2%', '0.4%', '6.6%', '0.4%', '95.8']);
});
ok('both rate decisions on 17 December: result, last time and link', () => {
  const l = build(S, at('2026-12-18T10:00:00Z')).economicCalendar, b = gb('Official Bank Rate', '2026-12-17', l), e = eu('ECB Interest Rate', '2026-12-17', l);
  a.deepEqual([b.time, b.actual, b.previous], ['2026-12-17 12:00:00', '4.00%', '4.00%']); a.match(b.link, /december-2026$/); a.deepEqual([e.time, e.actual, e.previous], ['2026-12-17 13:15:00', '2.75%', '2.50%']); a.match(e.link, /ecb\.mp261217/);
  a.deepEqual([gb('Official Bank Rate', '2027-02-04').previous, eu('ECB Interest Rate', '2027-02-04').previous, eu('ECB Interest Rate', '2027-02-04').actual], ['4.00%', '2.75%', null]);
});
ok('rate wording: up, down and unchanged, and nothing if it is written another way', () => {
  const e = w => E.ecbRate(HTML('the interest rates on the deposit facility, the main refinancing operations and the marginal lending facility will ' + w)); a.equal(e('be decreased to 2.50%, 2.65% and 2.90% respectively'), '2.50%'); a.equal(e('remain unchanged at 2.75%, 2.90% and 3.15% respectively'), '2.75%'); a.equal(e('be changed soon'), null); a.equal(e('be increased to 9.75%, 2.90% and 3.15%'), null);
  const feed = t => E.boeRss('<rss>' + Array(5).fill('<item><title>Other news</title><link>https://www.bankofengland.co.uk/x</link><pubDate>Thu, 04 Feb 2027 09:00:00 Z</pubDate></item>').join('') + `<item><title>${t}</title><link>https://www.bankofengland.co.uk/y</link><pubDate>Thu, 04 Feb 2027 12:00:00 Z</pubDate></item></rss>`).map(x => x.rate);
  a.deepEqual(feed('Bank Rate reduced to 3.75% - February 2027 Monetary Policy Summary and Minutes'), ['3.75%']); a.deepEqual(feed('Bank rate increased to 4% - November 2026'), ['4.00%']); a.deepEqual(feed('What is Bank Rate?'), []);
});
ok('every 2027 rate meeting is there, even one the ECB writes differently', () => {
  a.deepEqual(E.ecbCal(S.ecbCal).filter(d => d < '2028'), ['2027-02-04', '2027-03-18', '2027-04-29', '2027-06-10', '2027-07-22', '2027-09-09', '2027-10-28', '2027-12-16']); a.deepEqual(E.boe(S.boe).days.map(x => x.day).filter(d => d < '2028'), ['2027-02-04', '2027-03-18', '2027-04-29', '2027-06-17', '2027-07-29', '2027-09-16', '2027-11-04', '2027-12-16']);
  a.throws(() => E.ecbCal(S.ecbCal.replace('29/04/2027 Governing Council of the ECB: monetary policy meeting in Frankfurt (Day 2), followed by press conference', '29/04/2027 Something else')), /new way/);
});
ok('UK result: appears on the day with the right month, never early, never the old one', () => {
  const t = at('2027-01-20T07:00:00Z'), got = { ...S, onsCpiY: plus('onsCpiY', '2026 DEC', '3.4', '2027-01-20') }, f = (g, now) => { const e = gb('CPI y/y', '2027-01-20', build(g, now).economicCalendar); return [e.actual, e.previous, e.covers]; };
  a.deepEqual(f(got, t + MIN), ['3.4%', '3.6%', 'December 2026']); a.deepEqual(f(got, t - MIN), [null, '3.6%', 'December 2026']); a.deepEqual(f(S, t + MIN), [null, '3.6%', 'December 2026']);
});
ok('UK jobs: three months, filed by ONS under the middle one', () => {
  const g = { ...S, onsJobless: plus('onsJobless', '2026 OCT', '4.8', '2027-01-19'), onsPay: plus('onsPay', '2026 NOV', '3.1', '2027-01-19') }, l = build(g, at('2027-01-19T07:05:00Z')).economicCalendar, u = gb('Unemployment Rate', '2027-01-19', l), p = gb('Average Earnings 3m/y', '2027-01-19', l);
  a.deepEqual([u.actual, u.previous, u.covers], ['4.8%', '4.7%', 'September to November 2026']); a.deepEqual([p.actual, p.previous], ['3.1%', '3.3%']); const j = JSON.parse(S.onsSoon); j.breakdown.total++; j.got++; j.releases.push({ uri: '/releases/uklabourmarketfebruary2027', description: { title: 'UK Labour Market February 2027', release_date: '2027-02-16T07:00:00.000Z', finalised: true } }); a.equal(gb('Unemployment Rate', '2027-02-16', build({ ...S, onsSoon: JSON.stringify(j) }, at('2027-01-20T12:00:00Z')).economicCalendar).covers, 'October to December 2026');
});
ok('euro flash and final are kept apart, though they share one number', () => {
  const flash = { ...S, esPrices: esPlus('esPrices', '2026-12', [3.5, 2.3], '2027-01-06T11:00:00+0100') }, l = build(flash, at('2027-01-06T10:01:00Z')).economicCalendar;
  a.deepEqual([eu('CPI Flash Estimate y/y', '2027-01-06', l).actual, eu('Core CPI Flash Estimate y/y', '2027-01-06', l).actual, eu('CPI Flash Estimate y/y', '2027-01-06', l).previous], ['3.5%', '2.3%', '3.7%']);
  a.equal(eu('CPI Flash Estimate y/y', '2027-01-06', build(flash, at('2027-01-06T09:59:00Z')).economicCalendar).actual, null);
  a.equal(eu('CPI y/y, final count', '2027-01-19', build(flash, at('2027-01-19T10:05:00Z')).economicCalendar).actual, null, 'the flash number must not pose as the final one');
  a.equal(eu('CPI y/y, final count', '2027-01-19', build({ ...S, esPrices: esPlus('esPrices', '2026-12', [3.6, 2.3], '2027-01-19T11:00:00+0100') }, at('2027-01-19T10:05:00Z')).economicCalendar).actual, '3.6%');
});
ok('London and Frankfurt times are right either side of the clock change', () => {
  const z = (zone, d, t) => new Date(R.clock(zone, d, t)).toISOString().slice(11, 16); a.equal(z(E.LONDON, '2027-03-18', '12:00'), '12:00'); a.equal(z(E.LONDON, '2027-04-29', '12:00'), '11:00'); a.equal(z(E.FRANKFURT, '2027-03-18', '14:15'), '13:15'); a.equal(z(E.FRANKFURT, '2027-04-29', '14:15'), '12:15');
  a.equal(eu('CPI Flash Estimate y/y', '2027-01-06').time, '2027-01-06 10:00:00');
});
ok('a different report with a similar name is not mixed in', () => {
  const r = title => ({ uri: '/releases/x', description: { title, release_date: '2027-01-22T09:30:00.000Z', finalised: true } }), f = (...t) => E.onsDates(E.SOURCES.onsSoon.trim(JSON.stringify({ breakdown: { total: t.length }, releases: t.map(r) }))).map(x => [x.kind, x.per]);
  a.deepEqual(f('UK trade, quarterly goods and services: July to September 2026', 'UK trade in services by partner country: July to September 2026', 'Public sector finances, UK: December 2026 time series'), []);
  a.deepEqual(f('UK Labour Market February 2027', 'Retail Sales; Great Britain: December 2026', 'GDP first quarterly estimate, UK: October to December 2026'), [['uk labour market', '2027-02'], ['retail sales, great britain', '2026-12'], ['gdp first quarterly estimate, uk', '2026-Q4']]);
  const off = r('UK Trade: November 2026'); off.description.cancelled = true; a.equal(E.onsDates(JSON.stringify({ breakdown: { total: 1 }, releases: [off] })).length, 0); a.throws(() => E.onsDates(JSON.stringify({ breakdown: { total: 200 }, releases: [r('UK Trade: November 2026')] })), /cut short/);
});
ok('the wrong series, a new shape or a renamed report is refused', () => {
  a.throws(() => E.READ.onsCpiY(S.onsCore)); a.throws(() => E.READ.esGdp(JSON.stringify({ ...JSON.parse(S.esGdp), size: [1, 2, 1, 1, 1, 4] }))); a.throws(() => E.esCal(S.esCal.replace(/Flash estimate inflation euro area/g, 'Quick prices')), /flash/);
});
ok('keeping only the part we use changes nothing', () => ['onsSoon', 'onsPast', 'boe', 'boeRss', 'ecbCal', 'ecbList', 'esCal', 'onsCpiY', 'onsGdp1'].forEach(k => a.deepEqual(E.READ[k](E.SOURCES[k].trim(S[k])), E.READ[k](S[k]), k)));
ok('one dead UK or euro source is named, and the rest still works', () => { const x = build({ ...S, boe: null, onsCpiY: '<html>', esCal: '[]' }, NOW); a.deepEqual(['Bank of England dates', 'UK inflation numbers', 'Euro area statistics dates'].filter(m => !x.missing.includes(m)), []); a.equal(gb('CPI y/y', '2027-01-20', x.economicCalendar).previous, null); a.equal(gb('Core CPI y/y', '2027-01-20', x.economicCalendar).previous, '2.8%'); a.ok(eu('ECB Interest Rate', '2027-02-04', x.economicCalendar)); });
ok('German dates miss weekends and euro holidays, and warn before they run out', () => { const h = new Set(D.HOLIDAYS_EURO); ['ifo', 'zew', 'deCpi', 'deGdp', 'deOrders', 'deMake'].forEach(k => D.DAYS[k].forEach(d => a.ok(![0, 6].includes(new Date(d).getUTCDay()) && !h.has(d), k + d))); a.ok(build(S, at('2027-12-05T12:00:00Z')).missing.includes('German dates for 2028')); a.ok(!build(S, at('2027-11-20T12:00:00Z')).missing.some(x => /German/.test(x))); });

/* ---------- the refresher, with a pretend clock and pretend internet ---------- */
(async () => {
  const okA = async (name, f) => { await f(); n++; console.log('ok  ' + name); }, quiet = { warn() {} };
  const plain = u => String(u).replace(/\d{4}-\d\d-\d\d/g, 'DAY'), key = (u, t = NOW) => Object.keys(SOURCES).find(k => plain(u) === plain(typeof SOURCES[k].url === 'function' ? SOURCES[k].url(t) : SOURCES[k].url)) || Object.keys(SAVED.links).find(k => SAVED.links[k] === u);
  const world = (o = {}) => { const w = { t: NOW, raw: { ...S }, down: new Set(), hits: {}, kept: null, saves: 0, ...o }; w.get = async u => { const k = key(u, w.t); w.hits[k] = (w.hits[k] || 0) + 1; await new Promise(r => setImmediate(r)); if (w.down === 'all' || w.down.has(k)) throw new Error('offline'); return w.raw[k] == null ? { ok: false, status: 404 } : { ok: true, text: async () => w.raw[k] }; }; w.store = { load: async () => w.kept, save: async z => { w.saves++; w.kept = z; } }; w.start = () => createNews({ store: w.store, get: w.get, now: () => w.t, log: quiet }); w.news = w.start(); return w; };
  const find = (l, name, day) => row(name, day, l.economicCalendar), settle = () => new Promise(r => setTimeout(r, 15));

  await okA('a hundred visitors at once make one round of requests', async () => { const w = world(); const l = await Promise.all(Array.from({ length: 100 }, () => w.news.read())); a.ok(l.every(x => x.economicCalendar.length === rows.length)); a.ok(Object.values(w.hits).every(x => x === 1), JSON.stringify(w.hits)); });
  await okA('calm times are gentle on the publishers', async () => { const w = world(); for (let i = 0; i < 120; i++) { await w.news.read(); w.t += MIN; if (w.t > at('2026-12-28T13:25:00Z')) break; } a.ok(w.hits.bls === 1 && w.hits.census === 1 && w.hits.beaRss <= 5, JSON.stringify(w.hits)); });
  await okA('release day: asks every minute until the number is in, then stops', async () => {
    const w = world({ t: at('2026-12-28T13:20:00Z') }); await w.news.read(); const seen = [];
    for (let i = 0; i < 40; i++) { w.t += MIN; if (i === 14) w.raw.censusRss = S.censusRss.replace(/The advance international trade deficit in goods increased to \$149\.5 billion in October from \$135\.1 billion in September/, 'The advance international trade deficit in goods decreased to $140.2 billion in November from $149.9 billion in October').replace(/October 2026: 10\.7° % Change<br>September 2026: 2\.2°/, 'November 2026: -6.5° % Change<br>October 2026 (r): 10.9°').replace(/(adv_intl_trade<\/guid>\s*<pubDate>)[^<]+/, '$1Mon, 28 Dec 2026 08:30:00 -0500').replace(/October 2026: \+0\.9 % Change in Inventories<br>September 2026 \(r\): \+0\.8/, 'November 2026: +0.4 % Change in Inventories<br>October 2026 (r): +0.9').replace(/(adv_mwts<\/guid>\s*<pubDate>)[^<]+/, '$1Mon, 28 Dec 2026 08:30:00 -0500'); seen.push([find(await w.news.read(), 'Goods Trade Balance', '2026-12-28').actual, w.hits.censusRss]); }
    a.equal(seen[13][0], null); a.equal(seen[14][0], '-140.2B'); a.ok(seen[14][1] >= 5 && seen[14][1] <= 8, 'asked each minute: ' + seen[14][1]); a.equal(seen[25][1], seen[15][1], 'then stopped'); a.equal(w.hits.bls, 1, 'and left the others alone');
  });
  await okA('UK release day: asks for the four inflation numbers each minute, then stops', async () => {
    const w = world({ t: at('2027-01-20T06:58:00Z') }); await w.news.read(); const before = w.hits.onsCpiY;
    for (let i = 0; i < 40; i++) { w.t += MIN; if (i === 8) ['onsCpiY', 'onsCpiM', 'onsCore', 'onsServ'].forEach(k => { w.raw[k] = plus(k, '2026 DEC', '3.4', '2027-01-20'); }); await w.news.read(); }
    const l = await w.news.read(); a.equal(row('CPI y/y', '2027-01-20', l.economicCalendar, 'GBP').actual, '3.4%'); a.ok(w.hits.onsCpiY - before >= 6 && w.hits.onsCpiY - before <= 9, 'asked ' + (w.hits.onsCpiY - before)); a.ok(w.hits.esGdp <= 2 && w.hits.boeRss <= 2, 'left the others alone');
  });
  await okA('an ECB decision is read from its own page, once', async () => {
    const link = '/press/pr/date/2027/html/ecb.mp270204~abcdef0123.en.html', w = world({ t: at('2027-02-04T13:10:00Z') }), was = w.get; w.raw.ecbList = null; let asked = 0;      // in January the new year's page does not exist yet
    a.equal(row('ECB Interest Rate', '2027-02-04', (await w.news.read()).economicCalendar, 'EUR').previous, '2.75%'); w.raw.ecbList = `<dt isoDate="2027-02-04"><a href="${link}">`; const get = async u => { if (u.endsWith(link)) { asked++; return { ok: true, text: async () => HTML('the interest rates on the deposit facility, the main refinancing operations and the marginal lending facility will be decreased to 2.50%, 2.65% and 2.90% respectively') }; } return was(u); };
    const news = createNews({ store: w.store, get, now: () => w.t, log: quiet }); w.t = at('2027-02-04T13:16:00Z'); let l; for (let i = 0; i < 5; i++) { l = await news.read(); w.t += MIN; }
    const e = row('ECB Interest Rate', '2027-02-04', l.economicCalendar, 'EUR'); a.deepEqual([e.actual, e.previous, asked], ['2.50%', '2.75%', 1]);
  });
  await okA('never more than three requests at once to one publisher', async () => { const w = world(), was = w.get; let top = 0; const on = {}; const get = async u => { const h = new URL(u).host; on[h] = (on[h] || 0) + 1; top = Math.max(top, on[h]); try { return await was(u); } finally { on[h]--; } }; await createNews({ store: { load: async () => null, save: async () => {} }, get, now: () => w.t, log: quiet }).read(); a.equal(top, 3); });
  await okA('never more than 20 asks a day to the jobs and prices office', async () => { const w = world({ t: at('2027-01-08T13:00:00Z') }); for (let i = 0; i < 600; i++) { await w.news.read(); w.t += MIN; } a.ok(w.hits.bls <= 20 && w.hits.bls >= 10, 'asked ' + w.hits.bls); });
  await okA('a broken or odd page never replaces a good copy, and is named if it goes on', async () => {
    const w = world(); await w.news.read(); w.raw.bls = JSON.stringify({ status: 'REQUEST_NOT_PROCESSED', message: ['daily threshold'] }); w.raw.censusRss = '<html>Maintenance</html>'; w.down.add('fomc'); w.t += 7 * HOUR; let l = await w.news.read();
    a.equal(find(l, 'Non-Farm Employment Change', '2027-01-08').previous, '-6K'); a.equal(find(l, 'Retail Sales m/m', '2027-01-15').previous, '0.0%'); a.ok(find(l, 'Federal Funds Rate', '2027-01-27'));
    for (let i = 0; i < 20; i++) { w.t += HOUR; l = await w.news.read(); } a.ok(['US jobs and price numbers', 'Census Bureau numbers', 'Fed meeting dates'].every(x => l.missing.includes(x)), l.missing.join()); a.ok(!l.missing.includes('Fed speeches'));
    w.raw = { ...S }; w.down.clear(); w.t += HOUR; l = await w.news.read(); a.deepEqual(l.missing, []);
  });
  await okA('a restart carries on from the saved copy, even with no internet', async () => { const w = world(); await w.news.read(); await settle(); a.equal(w.saves, 1); a.ok(w.kept.length < 9e5); w.down = 'all'; const l = await w.start().read(); a.equal(l.economicCalendar.length, rows.length); a.deepEqual(l.missing, []); a.equal(Date.parse(l.fetchedAt), NOW); });
  await okA('no saved copy and no internet: says what is missing and invents nothing', async () => { const w = world({ down: 'all' }); const l = await w.news.read(); a.ok(l.missing.length >= 9, l.missing.join()); a.ok(l.economicCalendar.every(e => e.actual == null && e.previous == null)); });
  await okA('storage trouble never stops the page', async () => { const w = world(); w.store.load = async () => { throw new Error('no database'); }; w.store.save = async () => { throw new Error('no database'); }; const l = await w.start().read(); a.equal(l.economicCalendar.length, rows.length); await settle(); });
  await okA('a slow source does not keep visitors waiting', async () => { const w = world(); await w.news.read(); const was = w.get; w.t += 7 * HOUR; let free; const gate = new Promise(r => { free = r; }); w.get = null; const slow = createNews({ store: { load: async () => w.kept, save: async () => {} }, get: async u => { await gate; return was(u); }, now: () => w.t, log: quiet }); await settle(); const t = Date.now(), l = await slow.read(); a.ok(l.economicCalendar.length && Date.now() - t < 4600, 'waited ' + (Date.now() - t)); free(); await settle(); });
  await okA('the web address answers, and says so plainly when it cannot', async () => {
    const express = require('express'), { createNewsRouter } = require('../routes/news'), app = express(); const w = world(); app.use('/api/news', createNewsRouter({ news: w.news })); app.use('/bad', createNewsRouter({ news: { read: async () => { throw new Error('x'); } } }));
    const s = app.listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r)); const u = 'http://127.0.0.1:' + s.address().port, err = console.error; console.error = () => {};
    const g = await fetch(u + '/api/news'), j = await g.json(); a.equal(g.status, 200); a.equal(j.live, true); a.equal(j.economicCalendar.length, rows.length); const b = await fetch(u + '/bad'); a.equal(b.status, 503); a.equal((await b.json()).live, false); console.error = err; s.close();
  });
  console.log(n + ' passed');
})().catch(e => { console.error(e); process.exit(1); });
