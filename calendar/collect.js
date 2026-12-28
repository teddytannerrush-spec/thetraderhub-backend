/* collect.js — builds the news list from the people who publish it: the US here, the UK and euro area in europe.js. Free, no keys, no accounts. No fetching in here: refresh.js does that. */
'use strict';
const R = require('./read.js'), D = require('./dates.js'), EU = require('./europe.js');
const HOUR = 36e5, DAY = 864e5;
const SERIES = { cpi: 'CUSR0000SA0', core: 'CUSR0000SA0L1E', cpiY: 'CUUR0000SA0', coreY: 'CUUR0000SA0L1E', jobs: 'CES0000000001', rate: 'LNS14000000', pay: 'CES0500000003', ppi: 'WPSFD4', jolts: 'JTS000000000000000JOL' };
const LINK = { cpi: 'https://www.bls.gov/news.release/cpi.nr0.htm', jobs: 'https://www.bls.gov/news.release/empsit.nr0.htm', ppi: 'https://www.bls.gov/news.release/ppi.nr0.htm', jolts: 'https://www.bls.gov/news.release/jolts.nr0.htm', eci: 'https://www.bls.gov/news.release/eci.nr0.htm', imports: 'https://www.bls.gov/news.release/ximpim.nr0.htm', census: 'https://www.census.gov/economic-indicators/', bea: 'https://www.bea.gov/news/current-releases', fomc: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', fedCal: 'https://www.federalreserve.gov/newsevents/calendar.htm', industry: 'https://www.federalreserve.gov/releases/g17/current/', credit: 'https://www.federalreserve.gov/releases/g19/current/', claims: 'https://www.dol.gov/ui/data.pdf', oil: 'https://www.eia.gov/petroleum/supply/weekly/', gas: 'https://ir.eia.gov/ngs/ngs.html', houses: 'https://www.fhfa.gov/data/hpi', ism: 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/', adp: 'https://adpemploymentreport.com/', michigan: 'https://www.sca.isr.umich.edu/', confidence: 'https://www.conference-board.org/topics/consumer-confidence' };

const must = (x, good, what) => { if (!good(x)) throw new Error(what); return x; };
const full = (o, n = 1) => Object.keys(o || {}).length > n;
/* Each reader throws unless the page holds what we need. A bad page therefore never replaces a good copy. */
const CENSUS_NAMES = [/^Advance Economic Indicators Report/, /^Advance Monthly Sales for Retail/, /^Advance Report on Durable Goods/, /^New Residential Construction/, /^New Residential Sales/, /^U\.S\. International Trade in Goods and Services/, /^Construction Spending/, /^Full Report - Manufacturers/, /^Manufacturing and Trade: Inventories/];
const READ = {
  bls: t => must(R.bls(JSON.parse(t)), x => Object.values(SERIES).every(k => full(x[k], 12)), 'a BLS series is missing'),
  censusRss: t => must(R.censusNumbers(t), x => ['adv_intl_trade', 'adv_mwts', 'retail_sales', 'durable_goods', 'housing_starts', 'home_sales', 'construction_value', 'mfg_orders', 'business_sales'].every(k => x[k] && x[k].per && full(/adv_intl|home_|housing/.test(k) ? x[k].level : x[k].change)), 'a Census number is missing'),
  beaRss: t => must(R.beaNumbers(t), x => ['GDP', 'Personal Income and Outlays', 'U.S. International Trade in Goods and Services'].every(k => x.some(i => (i.kind || '').startsWith(k) && i.per && i.val)), 'a BEA number is missing'),
  fedRss: t => must(R.items(t).filter(i => /issues FOMC statement/.test(i.title) && /^https:\/\/www\.federalreserve\.gov\//.test(i.link)).slice(0, 2).map(i => ({ at: i.at, link: i.link })), x => x.length && x.every(i => isFinite(i.at)), 'no Fed statement listed'),
  census: t => { const rows = R.censusDates(t), gone = CENSUS_NAMES.filter(re => !rows.some(r => re.test(r.name))); if (gone.length) throw new Error('Census no longer lists ' + gone.map(String).join(', ')); return rows; },      // a renamed row must shout, not vanish
  census0: t => R.censusDates(t),
  bea: t => { const j = JSON.parse(t); return { gdp: R.beaDates(j, 'Gross Domestic Product'), income: R.beaDates(j, 'Personal Income and Outlays') }; },
  fomc: (t, now) => { const y = new Date(now).getUTCFullYear(); return must([y, y + 1].flatMap(k => R.fomcDays(t, k)), x => x.length >= 8, 'too few Fed meetings'); },
  fed: t => R.fedEvents(JSON.parse(t.replace(/^\uFEFF/, ''))),
  michigan: t => must(R.nextMichigan(t), x => x > 0, 'no next date'),
  confidence: (t, now) => must(R.nextConfidence(t, now), x => x > 0, 'no next date'),
  ...EU.READ,
};
/* Reading a page is slow and its text rarely changes, so remember the last answer for each source. */
for (const k of Object.keys(READ)) { const read = READ[k]; let was = null; READ[k] = (t, now) => { const day = k === 'fomc' || k === 'confidence' ? new Date(now).toISOString().slice(0, 10) : ''; if (!was || was.t !== t || was.day !== day) was = { t, day, v: read(t, now) }; return was.v; }; }
const once = f => { const m = new Map(); return (t, x) => { const h = m.get(t); if (h && h.x === x) return h.v; const v = f(t, x); if (m.size > 4) m.clear(); m.set(t, { x, v }); return v; }; }, pceTable = once(R.pceTable), fedRate = once(R.fedRate);

/* raw = the last good copy of each source. links = which page each follow-up copy came from. days = dates seen for the two surveys. late = sources that keep failing. */
function build({ raw: got, links = {}, days = {}, late = [] }, now = Date.now()) {
  const list = [], missing = [...late], put = (t, lvl, name, by, link, o = {}) => list.push({ t, lvl, name, by, link, cur: 'USD', per: null, actual: null, was: null, sure: true, ...o });
  const part = (name, f, spare) => { try { return f(); } catch (e) { missing.push(name); return spare; } };
  const months = (key, f) => Object.entries(D.BY_MONTH).forEach(([y, m]) => m[key].forEach((d, i) => { if (d) f(`${y}-${String(i + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, `${y}-${String(i + 1).padStart(2, '0')}`); }));
  const BLS = 'Bureau of Labor Statistics';
  const num = (t, per, f) => ({ from: 'bls', per, actual: t <= now ? f(per) : null, was: f(R.back(per)) });

  /* Jobs, prices, pay */
  const b = part('US jobs and price numbers', () => READ.bls(got.bls), {}), S = k => b[SERIES[k]];
  months('jobs', (d, m) => { const t = R.newYork(d, '08:30'), p = R.back(m);
    put(t, 3, 'Non-Farm Employment Change', BLS, LINK.jobs, num(t, p, x => R.rise(S('jobs'), x)));
    put(t, 3, 'Unemployment Rate', BLS, LINK.jobs, num(t, p, x => R.level(S('rate'), x, v => v.toFixed(1) + '%')));
    put(t, 3, 'Average Hourly Earnings m/m', BLS, LINK.jobs, num(t, p, x => R.change(S('pay'), x, 1))); });
  const cpi = (t, p) => [['CPI m/m', 'cpi', 1], ['Core CPI m/m', 'core', 1], ['CPI y/y', 'cpiY', 12], ['Core CPI y/y', 'coreY', 12]].forEach(([n, k, back]) => put(t, 3, n, BLS, LINK.cpi, num(t, p, x => R.change(S(k), x, back))));
  months('cpi', (d, m) => cpi(R.newYork(d, '08:30'), R.back(m)));
  months('ppi', (d, m) => { const t = R.newYork(d, '08:30'); put(t, 3, 'PPI m/m', BLS, LINK.ppi, num(t, R.back(m), x => R.change(S('ppi'), x, 1))); });
  months('eci', d => put(R.newYork(d, '08:30'), 2, 'Employment Cost Index q/q', BLS, LINK.eci));
  months('imports', d => put(R.newYork(d, '08:30'), 1, 'Import Prices m/m', BLS, LINK.imports));
  /* Two JOLTS reports can fall in one calendar month, so the month it covers is counted along the list, not from the date. */
  D.DAYS.jolts.forEach((d, i) => { const t = R.newYork(d, '10:00'); put(t, 2, 'JOLTS Job Openings', BLS, LINK.jolts, num(t, R.back('2026-10', -i), x => R.level(S('jolts'), x, v => R.fixed(v / 1000, 2) + 'M'))); });

  /* Shops, factories, homes, trade */
  const c = part('Census Bureau numbers', () => READ.censusRss(got.censusRss), {}), CB = 'Census Bureau';
  const bn = part('Economic Analysis numbers', () => READ.beaRss(got.beaRss), []);
  const fromCensus = (id, kind) => (t, per) => { const i = c[id], v = i && i[kind]; return { from: 'censusRss', per, actual: v && t <= now && i.at >= t - HOUR ? v[per] || null : null, was: v ? v[R.back(per)] || null : null }; };
  const trade = (t, per) => { const v = bn.filter(i => i.kind === 'U.S. International Trade in Goods and Services'), cur = v.find(i => i.per === per), old = v.find(i => i.per === R.back(per)); return { from: 'beaRss', per, actual: t <= now && cur ? cur.val : null, was: cur && t <= now ? cur.prevVal : old ? old.val : null }; };
  const CENSUS = [
    [/^Advance Economic Indicators Report/, [[1, 'Goods Trade Balance', fromCensus('adv_intl_trade', 'level')], [1, 'Prelim Wholesale Inventories m/m', fromCensus('adv_mwts', 'change')]]],
    [/^Advance Monthly Sales for Retail/, [[3, 'Retail Sales m/m', fromCensus('retail_sales', 'change')]]],
    [/^Advance Report on Durable Goods/, [[2, 'Durable Goods Orders m/m', fromCensus('durable_goods', 'change')]]],
    [/^New Residential Construction/, [[1, 'Housing Starts', fromCensus('housing_starts', 'level')]]],
    [/^New Residential Sales/, [[2, 'New Home Sales', fromCensus('home_sales', 'level')]]],
    [/^U\.S\. International Trade in Goods and Services/, [[1, 'Trade Balance', trade, 'https://www.bea.gov/data/intl-trade-investment/international-trade-goods-and-services']]],
    [/^Construction Spending/, [[1, 'Construction Spending m/m', fromCensus('construction_value', 'change')]]],
    [/^Full Report - Manufacturers/, [[1, 'Factory Orders m/m', fromCensus('mfg_orders', 'change')]]],
    [/^Manufacturing and Trade: Inventories/, [[1, 'Business Inventories m/m', fromCensus('business_sales', 'change')]]],
  ];
  const seen = new Set();
  const addCensus = rows => rows.forEach(r => { const hit = CENSUS.find(x => x[0].test(r.name)); if (!hit || !r.per) return; hit[1].forEach(([lvl, name, f, link]) => { const id = r.t + name; if (seen.has(id)) return; seen.add(id); put(r.t, lvl, name, CB, link || LINK.census, f(r.t, r.per)); }); });
  part('Census Bureau dates', () => {
    const rows = READ.census(got.census); addCensus(rows);
    /* Around New Year the main page has already moved on, so last year's page is needed too. */
    try { addCensus(READ.census0(got.census0)); } catch (e) { if (!rows.some(r => r.t <= now)) throw e; }
  });

  /* The whole economy, and the Fed's favourite inflation measure */
  const EA = 'Bureau of Economic Analysis';
  part('Economic Analysis dates', () => {
    const when = READ.bea(got.bea), near = (i, t) => Math.abs(i.at - t) < 12 * HOUR;
    const g = bn.filter(i => /^(GDP|Gross Domestic Product)( \(|$)/.test(i.kind || '') && i.val && isFinite(i.at)).sort((x, y) => x.at - y.at);
    when.gdp.forEach(t => { const cur = t <= now ? g.find(i => near(i, t)) : null, old = g.filter(i => i.at < t - 12 * HOUR && i.at > t - 45 * DAY).pop();      // never an old one: the feed drops some
      put(t, 3, 'GDP, yearly pace', EA, cur ? cur.link : LINK.bea, { from: 'beaRss', per: cur ? cur.per : null, actual: cur ? cur.val : null, was: old ? old.val : null }); });
    const inc = bn.filter(i => i.kind === 'Personal Income and Outlays' && i.per).sort((x, y) => y.at - x.at), top = inc[0], tab = top && got.pce && links.pce === top.link ? pceTable(got.pce, top.per) : {};
    if (!tab.core) missing.push('Core PCE number');
    when.income.forEach(t => {
      const cur = t <= now ? inc.find(i => near(i, t)) : null, first = !cur && top && t > top.at && !when.income.some(x => x > top.at + 12 * HOUR && x < t);      // only the very next release knows its "last time"
      const per = cur ? cur.per : first ? R.back(top.per, -1) : null, v = k => ({ from: 'beaRss', per, actual: cur && tab[k] ? tab[k][per] || null : null, was: per && tab[k] ? tab[k][R.back(per)] || null : null }), link = cur ? cur.link : LINK.bea;
      put(t, 3, 'Core PCE Price Index m/m', EA, link, v('core')); put(t, 2, 'PCE Price Index m/m', EA, link, v('pce')); put(t, 1, 'Personal Spending m/m', EA, link, v('spend'));
    });
  });

  /* The Fed */
  const FED = 'Federal Reserve';
  part('Fed meeting dates', () => {
    const meets = READ.fomc(got.fomc, now);
    let said = []; try { said = READ.fedRss(got.fedRss).map((l, i) => ({ ...l, rate: got['fomc' + i] && links['fomc' + i] === l.link ? fedRate(got['fomc' + i]) : null })); } catch { /* named just below */ }
    if (!said.length || !said[0].rate) missing.push('Fed interest rate number');
    meets.forEach(d => { const t = R.newYork(d, '14:00'), cur = t <= now ? said.find(s => Math.abs(s.at - t) < 6 * HOUR) : null, old = said.find(s => s.at < t - 6 * HOUR);
      const next = !cur && t > now && meets.every(x => R.newYork(x, '14:00') <= now || x >= d);
      put(t, 3, 'Federal Funds Rate', FED, cur ? cur.link : LINK.fomc, { from: 'fedRss', actual: cur ? cur.rate : null, was: cur || next ? (old || {}).rate || null : null }); put(t, 3, 'FOMC Statement', FED, cur ? cur.link : LINK.fomc, { words: true }); put(R.newYork(d, '14:30'), 3, 'FOMC Press Conference', FED, LINK.fomc, { words: true });
      put(t + 21 * DAY + (R.newYork(new Date(Date.parse(d) + 21 * DAY).toISOString().slice(0, 10), '14:00') - t - 21 * DAY), 3, 'FOMC Meeting Minutes', FED, LINK.fomc, { words: true }); });
  });
  part('Fed speeches', () => READ.fed(got.fed).forEach(e => { if (e.type === 'Beige') return put(e.t, 1, 'Beige Book', FED, LINK.fedCal, { words: true }); if (!/^(Speeches|Testimony)$/.test(e.type)) return; const who = /-\s*((?:Vice )?Chair(?:man|woman)?(?: for Supervision)?|Governor)\s+(.+)$/.exec(e.title); if (!who) return; put(e.t, /^Chair/.test(who[1]) ? 3 : 1, `Fed ${who[1]} ${who[2].split(' ').pop()} Speaks`, FED, LINK.fedCal, { words: true, about: e.about }); }));
  months('industry', d => put(R.newYork(d, '09:15'), 1, 'Industrial Production m/m', FED, LINK.industry));
  months('credit', d => put(R.newYork(d, '15:00'), 1, 'Consumer Credit m/m', FED, LINK.credit));

  /* Dates only: the number is one click away at the publisher, because it is theirs to show or their site refuses programs */
  D.DAYS.houses.forEach(d => put(R.newYork(d, '09:00'), 1, 'House Prices (FHFA) m/m', 'Federal Housing Finance Agency', LINK.houses));
  D.DAYS.ismMfg.forEach(d => put(R.newYork(d, '10:00'), 3, 'ISM Manufacturing PMI', 'Institute for Supply Management', LINK.ism));
  D.DAYS.ismSvc.forEach(d => put(R.newYork(d, '10:00'), 3, 'ISM Services PMI', 'Institute for Supply Management', LINK.ism));
  D.DAYS.adp.forEach(d => put(R.newYork(d, '08:15'), 2, 'ADP Non-Farm Employment Change', 'ADP Research', LINK.adp));
  [['michigan', 'Consumer Sentiment (Michigan)', 'University of Michigan'], ['confidence', 'Consumer Confidence', 'The Conference Board']].forEach(([k, name, by]) => {
    const seen = new Set([...D.DAYS[k].map(d => R.newYork(d, '10:00')), ...(days[k] || [])]); part(name + ' date', () => seen.add(READ[k](got[k], now)));
    seen.forEach(t => put(t, 2, name, by, LINK[k]));
  });
  /* Dates copied by hand run out. Say so about a month before the first one we would miss, rather than let news quietly stop. */
  const last = new Date(now + 30 * DAY).toISOString().slice(0, 10);
  if (!D.BY_MONTH[last.slice(0, 4)]) missing.push('US jobs and price dates for ' + last.slice(0, 4));
  [['jolts', 'JOLTS'], ['houses', 'House price'], ['ismMfg', 'ISM'], ['ismSvc', 'ISM'], ['adp', 'ADP']].forEach(([k, n]) => { if (D.DAYS[k][D.DAYS[k].length - 1] < new Date(now).toISOString().slice(0, 10)) missing.push(n + ' dates'); });
  /* Weekly ones follow a rule. `sure: false` puts "usual time" beside them. */
  const shut = new Set(D.HOLIDAYS), from = Date.parse(new Date(now - 8 * DAY).toISOString().slice(0, 10) + 'T12:00:00Z');
  for (let i = 0; i < 380; i++) {
    const t = from + i * DAY, d = new Date(t).toISOString().slice(0, 10), wd = new Date(t).getUTCDay(), before = new Date(t - DAY).toISOString().slice(0, 10);
    if (wd === 3) { const m = D.OIL_MOVED[d]; put(R.newYork(m || d, m ? '12:00' : '10:30'), 1, 'Crude Oil Inventories', 'Energy Information Administration', LINK.oil); }
    if (wd === 4) { const m = D.GAS_MOVED[d]; put(R.newYork(m || d, m ? '12:00' : '10:30'), 1, 'Natural Gas Storage', 'Energy Information Administration', LINK.gas); put(R.newYork(D.CLAIMS_MOVED[d] || (shut.has(d) ? before : d), '08:30'), 2, 'Unemployment Claims', 'Department of Labor', LINK.claims, { sure: false }); }
  }
  EU.add({ raw: got, links, now, put, part, missing, read: READ });
  const stamp = t => new Date(t).toISOString().slice(0, 19).replace('T', ' '), LV = ['none', 'low', 'medium', 'high'], lo = now - 8 * DAY, hi = now + 42 * DAY;
  const rows = list.filter(e => e.t >= lo && e.t <= hi).map(e => ({ time: stamp(e.t), country: e.cur, currency: e.cur, impact: LV[e.lvl], event: e.name, actual: e.actual, estimate: null, previous: e.was, unit: '', covers: e.cover || (e.per ? R.periodName(e.per) : null), by: e.by, link: e.link, sure: e.sure, words: !!e.words, about: e.about || null, from: e.from || null }));
  [['USD', D.HOLIDAYS, 'America/New_York'], ['GBP', D.HOLIDAYS_UK, EU.LONDON], ['EUR', D.HOLIDAYS_EURO, EU.FRANKFURT]].forEach(([cur, days, zone]) => days.map(d => R.clock(zone, d, '12:00')).filter(t => t >= lo && t <= hi).forEach(t => rows.push({ time: stamp(t), country: cur, currency: cur, impact: 'none', event: 'Bank Holiday', actual: null, estimate: null, previous: null, unit: '' })));
  rows.sort((x, y) => x.time < y.time ? -1 : x.time > y.time ? 1 : 0);
  return { live: true, source: 'official', covers: ['USD', 'GBP', 'EUR'], fetchedAt: new Date(now).toISOString(), datesRead: D.READ, missing: [...new Set(missing)], economicCalendar: rows };
}
module.exports = { build, READ, SERIES };
