/* europe.js — UK and euro area news, from the people who publish it. Same house rule as read.js: if a page does not say exactly what we expect, show nothing.
   UK: Office for National Statistics (ONS) and the Bank of England. Euro area: the European Central Bank (ECB) and Eurostat.
   NOT used, because their robots.txt says no: the Bank of England's interactive database, and Eurostat's search feed. */
'use strict';
const R = require('./read.js'), D = require('./dates.js');
const MIN = 60e3, HOUR = 36e5, DAY = 864e5, LONDON = 'Europe/London', FRANKFURT = 'Europe/Berlin';
const must = (x, good, what) => { if (!good(x)) throw new Error(what); return x; };
const day = t => new Date(t).toISOString().slice(0, 10);
const FULL = '(January|February|March|April|May|June|July|August|September|October|November|December)';
const iso = (d, m, y) => `${y}-${String(R.monthNo(m)).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/* ---- ONS ---- */
const ONS = 'https://www.ons.gov.uk/', PRICES = 'economy/inflationandpriceindices', GDP = 'economy/grossdomesticproductgdp', WORK = 'employmentandlabourmarket/peopleinwork/earningsandworkinghours';
/* id/dataset of each series, checked against the printed reports on 28 Dec 2026. */
const SERIES = {
  onsCpiY: [PRICES, 'd7g7/mm23', 'UK inflation numbers'], onsCpiM: [PRICES, 'd7oe/mm23', 'UK inflation numbers'], onsCore: [PRICES, 'dko8/mm23', 'UK inflation numbers'], onsServ: [PRICES, 'd7nn/mm23', 'UK inflation numbers'],
  onsGdpM: [GDP, 'ecyx/mgdp', 'UK GDP numbers'], onsGdp1: [GDP, 'ihyq/pn2', 'UK GDP numbers'], onsGdpQ: [GDP, 'ihyq/qna', 'UK GDP numbers'],
  onsMake: ['economy/economicoutputandproductivity/output', 'k27q/diop', 'UK factory numbers'],
  onsTrade: ['economy/nationalaccounts/balanceofpayments', 'fsie/mret', 'UK trade numbers'],      // leaves out precious metals, like the headline in the report: gold bars moving through London swamp the rest
  onsShops: ['businessindustryandtrade/retailindustry', 'j5ec/drsi', 'UK shop sales numbers'],
  onsJobless: ['employmentandlabourmarket/peoplenotinwork/unemployment', 'mgsx/lms', 'UK jobs numbers'], onsPay: [WORK, 'kac3/lms', 'UK jobs numbers'], onsPayReg: [WORK, 'kai9/lms', 'UK jobs numbers'],
  onsDebt: ['economy/governmentpublicsectorandtaxes/publicsectorfinance', 'j5ii/pusf', 'UK borrowing numbers'],
};
/* Fifty years of history arrives; the last year or so is kept. */
const trimSeries = t => { const j = JSON.parse(t), d = j.description || {}, cut = (a, n) => (a || []).slice(-n).map(x => ({ date: x.date, value: x.value, label: x.label })); return JSON.stringify({ description: { cdid: d.cdid, datasetId: d.datasetId, releaseDate: d.releaseDate }, months: cut(j.months, 14), quarters: cut(j.quarters, 6) }); };
function series(t, id) {
  const j = JSON.parse(t), d = j.description || {}, v = {}, label = {};
  if (`${d.cdid}/${d.datasetId}`.toLowerCase() !== id) throw new Error('not the series we asked for');
  const rows = /^ihyq/.test(id) ? j.quarters : j.months;
  (rows || []).forEach(x => { const m = /^(\d{4}) (?:Q([1-4])|([A-Z]{3}))$/.exec(x.date), p = m && (m[2] ? `${m[1]}-Q${m[2]}` : `${m[1]}-${String(R.monthNo(m[3])).padStart(2, '0')}`); if (p && /^-?\d+(\.\d+)?$/.test(x.value)) { v[p] = +x.value; label[p] = x.label; } });
  return must({ out: String(d.releaseDate).slice(0, 10), v, label }, x => /^\d{4}-\d\d-\d\d$/.test(x.out) && Object.keys(x.v).length >= 4, 'too few numbers');
}
const WANT = new RegExp(/^(Consumer price inflation, UK|GDP monthly estimate, UK|GDP first quarterly estimate, UK|GDP quarterly national accounts, UK|Index of Production, UK|UK Trade|UK Labour Market|Retail Sales[;,] Great Britain|Public sector finances, UK):? /.source + `(${FULL} .+)$`, 'i');      // the month must come straight after: 'UK trade, quarterly goods and services' is a different report
const trimDates = t => { const j = JSON.parse(t); return JSON.stringify({ breakdown: { total: (j.breakdown || {}).total }, got: j.got || (j.releases || []).length, releases: (j.releases || []).filter(r => WANT.test(r.description.title)).map(({ uri, description: d }) => ({ uri, description: { title: d.title, release_date: d.release_date, finalised: d.finalised, cancelled: d.cancelled, postponed: d.postponed } })) }); };
/* "October to December 2026" is a quarter; "December 2026" is a month. */
function span(s) { const m = new RegExp(`^${FULL} to ${FULL} (\\d{4})$`).exec(s); if (!m) return R.period(s); const a = R.monthNo(m[1]), b = R.monthNo(m[2]); return b - a === 2 && b % 3 === 0 ? `${m[3]}-Q${b / 3}` : null; }
function onsDates(t) {
  const j = JSON.parse(t); if (!Array.isArray(j.releases) || !j.breakdown || !(j.breakdown.total <= (j.got || j.releases.length))) throw new Error('the ONS list is cut short');
  return j.releases.map(r => { const m = WANT.exec(r.description.title); return m && !/time ?series$/i.test(m[2]) && !r.description.cancelled && !r.description.postponed ? { kind: m[1].toLowerCase().replace(';', ','), per: span(m[2]), t: Date.parse(r.description.release_date), sure: r.description.finalised === true, link: ONS.slice(0, -1) + r.uri } : null; }).filter(x => x && isFinite(x.t) && /^https:\/\/www\.ons\.gov\.uk\/releases\/[\w-]+$/.test(x.link));
}

/* ---- Bank of England ---- */
const RATE = /^Bank Rate (?:was )?(?:maintained|held|kept|increased|raised|reduced|cut|lowered|decreased)(?: by [\d.]+ percentage points?)?(?: at| to) (\d+(?:\.\d+)?)%/i;
const pct = (v, d) => R.fixed(+v, d) + '%';
function boe(html) {
  const s = R.text(html), days = [], re = /(\d{4}) (?:confirmed|provisional) dates(.*?)(?=\d{4} (?:confirmed|provisional) dates|Current Bank Rate|Monetary Policy Committee (?:voting|Reports)|$)/g; let m;
  while ((m = re.exec(s))) { const bits = m[2].split(new RegExp(`(?:Mon|Tues|Wednes|Thurs|Fri)day (?=\\d{1,2} ${FULL})`)); bits.forEach(b => { const x = new RegExp(`^(\\d{1,2}) ${FULL}\\b(.*)`).exec(b || ''); if (x) days.push({ day: iso(x[1], x[2], m[1]), report: /Monetary Policy Report/.test(x[3]) }); }); }
  const r = /Current Bank Rate (\d+(?:\.\d+)?)%/.exec(s);
  return must({ days, rate: r ? pct(r[1], 2) : null }, x => x.days.length >= 6 && x.rate, 'the Bank of England page has changed');
}
const trimBoe = t => { const s = R.text(t), i = s.search(/\d{4} confirmed dates/); return i < 0 ? s.slice(0, 200) : s.slice(i, i + 3500); };
const boeRss = t => must(R.items(t), x => x.length >= 5, 'the Bank of England feed is empty').map(i => ({ m: RATE.exec(i.title), at: i.at, link: i.link })).filter(i => i.m && isFinite(i.at) && /^https:\/\/www\.bankofengland\.co\.uk\//.test(i.link)).map(i => ({ at: i.at, link: i.link, rate: pct(i.m[1], 2) }));
const trimRss = t => '<rss>' + R.items(t).map(i => `<item><title>${/Bank Rate/i.test(i.title) ? i.title.replace(/[<&]/g, '') : '-'}</title><link>${i.link.replace(/[<&]/g, '')}</link><pubDate>${isFinite(i.at) ? new Date(i.at).toUTCString() : ''}</pubDate></item>`).join('') + '</rss>';

/* ---- European Central Bank ---- */
/* The page is one long run of "date text date text". Each meeting is two days and the decision is on the second. Now and then they leave out "(Day 1)" or "(Day 2)",
   but a press conference always follows a decision. Every other meeting day must be the day before one: if not, say so rather than lose a rate decision. */
const ecbMeets = t => [...R.text(t).matchAll(/(\d\d)\/(\d\d)\/(\d{4}) (Governing Council of the ECB: monetary policy meeting.*?)(?=\s*\d\d\/\d\d\/\d{4} |$)/g)];
const ecbCal = t => {
  const all = ecbMeets(t).map(m => ({ day: `${m[3]}-${m[2]}-${m[1]}`, yes: /\(Day 2\)|followed by press conference/.test(m[4]) })), out = all.filter(x => x.yes).map(x => x.day);
  if (all.some(x => !x.yes && !out.includes(day(Date.parse(x.day) + DAY)))) throw new Error('an ECB meeting is written in a new way');
  return must(out, x => x.length >= 4, 'too few ECB meetings');
};
const trimEcbCal = t => ecbMeets(t).map(m => m[0].slice(0, 220)).join(' ');
const ECB_ROW = /<dt isoDate="(\d{4}-\d\d-\d\d)">(?:(?!<dt)[\s\S])*?href="(\/press\/pr\/date\/\d{4}\/html\/ecb\.mp\d{6}~\w+\.en\.html)"/g;
const ecbList = t => must([...t.matchAll(ECB_ROW)].map(m => ({ day: m[1], link: 'https://www.ecb.europa.eu' + m[2] })), x => x.length, 'no ECB decisions listed');
const trimEcbList = t => [...t.matchAll(ECB_ROW)].map(m => `<dt isoDate="${m[1]}"><a href="${m[2]}">`).join('');
const SAID = /interest rates on the deposit facility, the main refinancing operations and the marginal lending facility will (?:be (?:increased|raised|decreased|lowered|reduced|cut) to|remain unchanged at) (\d+\.\d\d)%, (\d+\.\d\d)% and (\d+\.\d\d)%/;
function ecbRate(t) { const m = SAID.exec(R.text(t)); return m && +m[1] <= +m[2] && +m[2] <= +m[3] && +m[3] < 25 ? m[1] + '%' : null; }
const trimEcbRate = t => (SAID.exec(R.text(t)) || [''])[0];

/* ---- Eurostat ---- */
const EU_KINDS = [['flash', /^Flash estimate inflation euro area/], ['cpi', /^Inflation \(HICP\)/], ['jobless', /^Unemployment$/], ['shops', /^Retail trade$/], ['make', /^Industrial production$/], ['trade', /^International trade in goods$/], ['mood', /^Economic Sentiment Indicator/], ['gdp1', /^Preliminary flash estimate GDP/], ['gdp2', /^Flash estimate GDP/]];
const kindOf = title => (EU_KINDS.find(([, re]) => re.test(title)) || [])[0];
const trimEsCal = t => JSON.stringify(JSON.parse(t).filter(e => e.euroind && kindOf(e.title)).map(({ start, title, period }) => ({ euroind: true, start, title, period })));
/* The calendar writes 11:00 with a "Z", but means 11:00 in Frankfurt: Eurostat's own data is stamped 11:00+01:00 on those days. */
function esCal(t) {
  const out = JSON.parse(t).filter(e => e.euroind && kindOf(e.title)).map(e => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(e.start), q = /^Q([1-4])\/(\d{4})$/.exec(e.period || ''); return m && { kind: kindOf(e.title), t: R.clock(FRANKFURT, m[1], m[2]), per: q ? `${q[2]}-Q${q[1]}` : R.period(e.period || '') }; }).filter(Boolean);
  const gone = ['flash', 'cpi', 'jobless', 'shops', 'make', 'trade', 'mood'].filter(k => !out.some(x => x.kind === k)); if (gone.length) throw new Error('Eurostat no longer lists ' + gone.join(', ')); return out;
}
const ES = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/', EA = 'geo=EA21';
const DATA = {
  esPrices: ['prc_hicp_minr?format=JSON&geo=EA&unit=RCH_A&coicop18=TOTAL&coicop18=TOT_X_NRG_FOOD&lastTimePeriod=4', 'Euro area inflation numbers'],
  esGdp: [`namq_10_gdp?format=JSON&${EA}&unit=CLV_PCH_PRE&s_adj=SCA&na_item=B1GQ&lastTimePeriod=4`, 'Euro area GDP numbers'],
  esJobless: [`une_rt_m?format=JSON&${EA}&s_adj=SA&age=TOTAL&sex=T&unit=PC_ACT&lastTimePeriod=5`, 'Euro area jobs numbers'],
  esShops: [`sts_trtu_m?format=JSON&${EA}&indic_bt=VOL_SLS&nace_r2=G47&s_adj=SCA&unit=PCH_PRE&lastTimePeriod=4`, 'Euro area shop sales numbers'],
  esMake: [`sts_inpr_m?format=JSON&${EA}&indic_bt=PRD&nace_r2=B-D&s_adj=SCA&unit=PCH_PRE&lastTimePeriod=4`, 'Euro area factory numbers'],
  esTrade: [`ext_st_easitc?format=JSON&${EA}&partner=EXT_EA21&indic_et=TRD_VAL&sitc06=TOTAL&stk_flow=BAL_RT&lastTimePeriod=4`, 'Euro area trade numbers'],      // not adjusted for the season, like the headline
  esMood: [`ei_bssi_m_r2?format=JSON&${EA}&indic=BS-ESI-I&s_adj=SA&lastTimePeriod=4`, 'Euro area sentiment numbers'],
};
/* Everything in the answer must be pinned to one choice except time (and, for prices, the two kinds of inflation). */
function cube(t, two) {
  const j = JSON.parse(t), dims = j.id || [], extra = dims.filter((d, i) => d !== 'time' && d !== two && j.size[i] !== 1), n = d => { const x = j.dimension[d].category.index; return Object.keys(x).sort((a, b) => x[a] - x[b]); };
  if (extra.length || dims[dims.length - 1] !== 'time') throw new Error('Eurostat sent a different shape');
  const times = n('time'), kinds = two ? n(two) : [''], v = {};
  if (two && dims.slice(dims.indexOf(two) + 1, -1).some(d => j.size[dims.indexOf(d)] !== 1)) throw new Error('Eurostat sent a different shape');
  kinds.forEach((k, i) => { v[k] = {}; times.forEach((p, x) => { const y = j.value[i * times.length + x]; if (typeof y === 'number') v[k][p] = y; }); });
  return must({ out: Date.parse(String(j.updated).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')), v: two ? v : v[''] }, x => isFinite(x.out) && kinds.every(k => Object.keys(v[k]).length >= 2), 'too few numbers');
}

const READ = { onsSoon: onsDates, onsPast: onsDates, boe, boeRss, ecbCal, ecbList, ecbList0: ecbList, esCal, esPrices: t => must(cube(t, 'coicop18'), x => x.v.TOTAL && x.v.TOT_X_NRG_FOOD, 'a kind of inflation is missing') };
Object.entries(SERIES).forEach(([k, [, id]]) => { READ[k] = t => series(t, id); });
Object.keys(DATA).forEach(k => { READ[k] = READ[k] || (t => cube(t)); });

/* Where each one lives, how often to look in calm times (`every`), and how often once a result is due (`hot`). `trim` keeps the part we use. */
const search = (kind, a, b) => now => `https://api.beta.ons.gov.uk/v1/search/releases?limit=100&sort=release_date_asc&fromDate=${day(now + a * DAY)}&toDate=${day(now + b * DAY)}&release-type=type-${kind}`;
const mopo = year => `https://www.ecb.europa.eu/press/govcdec/mopo/${year}/html/index_include.en.html`, yearOf = t => new Date(t).getUTCFullYear();
const SOURCES = {
  onsSoon: { url: search('upcoming', -1, 44), every: 6 * HOUR, name: 'UK statistics dates', trim: trimDates },
  onsPast: { url: search('published', -9, 1), every: 3 * HOUR, name: 'UK statistics dates', trim: trimDates },
  boe: { url: 'https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates', every: 6 * HOUR, name: 'Bank of England dates', trim: trimBoe },
  boeRss: { url: 'https://www.bankofengland.co.uk/rss/news', every: 3 * HOUR, hot: MIN, name: 'Bank of England interest rate', trim: trimRss },
  ecbCal: { url: 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html', every: 12 * HOUR, name: 'European Central Bank dates', trim: trimEcbCal },
  ecbList: { url: now => mopo(yearOf(now)), every: 6 * HOUR, hot: MIN, quiet: true, trim: trimEcbList },      // each January this page does not exist until the first decision, so last year's is kept too: add() decides
  ecbList0: { url: now => yearOf(now - 70 * DAY) === yearOf(now) ? null : mopo(yearOf(now) - 1), every: DAY, quiet: true, trim: trimEcbList },
  esCal: { url: now => `https://ec.europa.eu/eurostat/o/calendars/eventsJson?theme=0&start=${day(now - 9 * DAY)}T00:00:00Z&end=${day(now + 44 * DAY)}T00:00:00Z&timeZone=Europe/London`, every: 6 * HOUR, name: 'Euro area statistics dates', trim: trimEsCal },
};
Object.entries(SERIES).forEach(([k, [path, id, name]]) => { SOURCES[k] = { url: `${ONS}${path}/timeseries/${id}/data`, every: 6 * HOUR, hot: MIN, name, trim: trimSeries }; });
Object.entries(DATA).forEach(([k, [q, name]]) => { SOURCES[k] = { url: ES + q, every: 6 * HOUR, hot: MIN, name }; });
const FOLLOW = { good: ecbRate, trim: trimEcbRate, last: raw => { const m = new Map(); ['ecbList', 'ecbList0'].forEach(k => { try { READ[k](raw[k]).forEach(x => m.set(x.day, x)); } catch { /* add() says so if neither is there */ } }); return [...m.values()].sort((a, b) => a.day < b.day ? 1 : -1).slice(0, 2); } };

/* Puts every UK and euro area row on the list. `part` names a source in "missing" when it cannot be read, and carries on. */
function add({ raw, links, now, put, part, missing, read = READ }) {
  const BY = 'Office for National Statistics', gb = (t, lvl, name, by, link, o) => put(t, lvl, name, by, link, { cur: 'GBP', ...o }), eu = (t, lvl, name, by, link, o) => put(t, lvl, name, by, link, { cur: 'EUR', ...o });
  const s = k => part(SOURCES[k].name, () => read[k](raw[k]), null);

  /* ---- UK ---- */
  const uk = {}; Object.keys(SERIES).forEach(k => { uk[k] = s(k); });
  /* A result needs both: the month it covers, and a stamp from release day or later. */
  const num = (k, t, per, f, at = per) => { const x = uk[k], ok = p => x && p && x.v[p] != null ? f(x.v[p]) : null; return { from: k, per, actual: t <= now && x && x.out >= day(t) ? ok(at) : null, was: at ? ok(R.back(at)) : null }; };
  const p1 = v => pct(v, 1), bn = v => R.fixed(v / 1000, 1) + 'B';
  const ROWS = {
    'consumer price inflation, uk': [[3, 'CPI y/y', 'onsCpiY', p1], [3, 'Core CPI y/y', 'onsCore', p1], [2, 'CPI m/m', 'onsCpiM', p1], [2, 'Services CPI y/y', 'onsServ', p1]],
    'gdp monthly estimate, uk': [[3, 'GDP m/m', 'onsGdpM', p1]],
    'gdp first quarterly estimate, uk': [[3, 'GDP q/q, first count', 'onsGdp1', p1]],
    'gdp quarterly national accounts, uk': [[1, 'GDP q/q, final count', 'onsGdpQ', p1]],
    'index of production, uk': [[1, 'Industrial Production m/m', 'onsMake', p1]],
    'uk trade': [[1, 'Goods Trade Balance', 'onsTrade', bn]],
    'retail sales, great britain': [[2, 'Retail Sales m/m', 'onsShops', p1]],
    'public sector finances, uk': [[1, 'Public Sector Borrowing', 'onsDebt', v => bn(-v)]],
  };
  const seen = new Set();
  ['onsPast', 'onsSoon'].forEach(k => (s(k) || []).forEach(r => {
    const id = r.kind + day(r.t); if (seen.has(id)) return; seen.add(id);      // on the day itself it can be in both lists
    if (r.kind === 'uk labour market') {
      /* Named after the month it comes out. It covers the three months ending two months before; ONS files unemployment under the middle one. */
      const out = day(r.t).slice(0, 7), last = r.per === out ? R.back(out, 2) : null, mid = last && R.back(last), cover = last ? `${R.periodName(R.back(last, 2)).split(' ')[0]} to ${R.periodName(last)}` : null, o = { sure: r.sure, cover };
      gb(r.t, 3, 'Unemployment Rate', BY, r.link, { ...num('onsJobless', r.t, last, p1, mid), ...o }); gb(r.t, 3, 'Average Earnings 3m/y', BY, r.link, { ...num('onsPay', r.t, last, p1), ...o }); gb(r.t, 2, 'Average Earnings 3m/y, no bonuses', BY, r.link, { ...num('onsPayReg', r.t, last, p1), ...o });
      return;
    }
    (ROWS[r.kind] || []).forEach(([lvl, name, key, f]) => gb(r.t, lvl, name, BY, r.link, { ...num(key, r.t, r.per, f), sure: r.sure }));
  }));

  const BOE = 'Bank of England', page = 'https://www.bankofengland.co.uk/monetary-policy/upcoming-mpc-dates', b = s('boe'), said = (s('boeRss') || []).sort((x, y) => y.at - x.at);
  if (b) {
    const meets = [...b.days], noon = d => R.clock(LONDON, d, '12:00'); said.forEach(x => { if (!meets.some(m => m.day === day(x.at))) meets.push({ day: day(x.at), report: false }); });
    meets.sort((x, y) => x.day < y.day ? -1 : 1);
    const next = meets.find(m => noon(m.day) > now);
    meets.forEach(m => { const t = noon(m.day), cur = t <= now ? said.find(x => day(x.at) === m.day) : null, old = said.find(x => day(x.at) < m.day), link = cur ? cur.link : page;
      gb(t, 3, 'Official Bank Rate', BOE, link, { from: 'boeRss', actual: cur ? cur.rate : null, was: m === next ? (said[0] && now - said[0].at < 2 * DAY ? said[0].rate : b.rate) : old ? old.rate : null });
      gb(t, 3, m.report ? 'Bank of England Minutes and Monetary Policy Report' : 'Bank of England Summary and Minutes', BOE, link, { words: true }); });
  }

  /* ---- Euro area ---- */
  const ECB = 'European Central Bank', cal = 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html', meets = s('ecbCal'), told = FOLLOW.last(raw).map((x, i) => ({ ...x, rate: raw['ecb' + i] && links['ecb' + i] === x.link ? ecbRate(raw['ecb' + i]) : null }));
  if (!told.length || !told[0].rate) missing.push('European Central Bank interest rate');
  if (meets) {
    const at = (d, h) => R.clock(FRANKFURT, d, h), all = [...new Set([...meets, ...told.map(x => x.day)])].sort(), next = all.find(d => at(d, '14:15') > now);
    all.forEach(d => { const t = at(d, '14:15'), cur = t <= now ? told.find(x => x.day === d) : null, old = told.find(x => x.day < d), link = cur ? cur.link : cal;
      eu(t, 3, 'ECB Interest Rate', ECB, link, { from: 'ecbList', actual: cur ? cur.rate : null, was: (cur || d === next) && old ? old.rate : null });
      eu(t, 3, 'ECB Statement', ECB, link, { words: true }); eu(at(d, '14:45'), 3, 'ECB Press Conference', ECB, cal, { words: true }); });
  }
  const EUROSTAT = 'Eurostat', E = {}; Object.keys(DATA).forEach(k => { E[k] = s(k); });
  const val = (k, t, per, f, kind) => { const x = E[k], v = x && (kind ? x.v[kind] : x.v), ok = p => v && p && v[p] != null ? f(v[p]) : null; return { from: k, per, actual: t <= now && x && x.out >= t - 10 * MIN ? ok(per) : null, was: per ? ok(R.back(per)) : null }; };
  const EU = {
    flash: [[3, 'CPI Flash Estimate y/y', 'esPrices', p1, 'TOTAL'], [3, 'Core CPI Flash Estimate y/y', 'esPrices', p1, 'TOT_X_NRG_FOOD']],
    cpi: [[1, 'CPI y/y, final count', 'esPrices', p1, 'TOTAL'], [1, 'Core CPI y/y, final count', 'esPrices', p1, 'TOT_X_NRG_FOOD']],
    gdp1: [[2, 'GDP q/q, first count', 'esGdp', p1]], gdp2: [[1, 'GDP q/q, second count', 'esGdp', p1]],
    jobless: [[1, 'Unemployment Rate', 'esJobless', p1]], shops: [[1, 'Retail Sales m/m', 'esShops', p1]], make: [[1, 'Industrial Production m/m', 'esMake', p1]],
    trade: [[1, 'Goods Trade Balance', 'esTrade', bn]], mood: [[1, 'Economic Sentiment', 'esMood', v => R.fixed(v, 1)]],
  };
  (s('esCal') || []).forEach(r => EU[r.kind].forEach(([lvl, name, key, f, kind]) => eu(r.t, lvl, name, EUROSTAT, 'https://ec.europa.eu/eurostat/news/euro-indicators', val(key, r.t, r.per, f, kind))));

  /* Dates only, copied by hand: the number is one click away. */
  const DE = 'Germany\'s Federal Statistical Office', DEL = 'https://www.destatis.de/EN/Press/press_node.html';
  [['ifo', '10:30', 2, 'German ifo Business Climate', 'ifo Institute', 'https://www.ifo.de/en/survey/ifo-business-climate-index', true], ['zew', '11:05', 2, 'German ZEW Economic Sentiment', 'ZEW', 'https://www.zew.de/en/publications/zew-expertises-research-reports/research-reports/business-cycle/zew-financial-market-survey', true],
    ['deCpi', '14:00', 2, 'German CPI, first count', DE, DEL, false], ['deGdp', '10:00', 2, 'German GDP q/q, first count', DE, DEL, false], ['deOrders', '08:00', 1, 'German Factory Orders m/m', DE, DEL, false], ['deMake', '08:00', 1, 'German Industrial Production m/m', DE, DEL, false]].forEach(([k, h, lvl, name, by, link, sure]) => {
    D.DAYS[k].forEach(d => eu(R.clock(FRANKFURT, d, h), lvl, name, by, link, { sure }));
  });
  const soon = day(now + 30 * DAY).slice(0, 4); if (!D.DAYS.zew.some(d => d.startsWith(soon))) missing.push('German dates for ' + soon);
}
module.exports = { add, READ, SOURCES, FOLLOW, SERIES, DATA, LONDON, FRANKFURT, span, series, onsDates, boe, boeRss, ecbCal, ecbList, ecbRate, esCal, cube };
