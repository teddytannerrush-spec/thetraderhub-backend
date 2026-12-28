/* reader.js — turns saved Telegram posts into signals. Fixed rules only, no AI (Telegram bars using its data for AI).
   One rule above all: never guess. Anything unclear becomes { kind: 'check', why } for a person to look at.

   read(text, { market })  one post  -> { kind: 'signal' | 'update' | 'claim' | 'check' | 'chat', … }
   assemble(events, opts)  the whole log -> { signals, check, counts }                                              */
'use strict';

/* ---------- markets ---------- */
const CUR = '(EUR|GBP|AUD|NZD|USD|CAD|CHF|JPY)', TAIL = '(?:M|\\.[A-Z]{1,4})?';
const FX = new Set(('EURUSD GBPUSD AUDUSD NZDUSD USDCAD USDCHF USDJPY EURGBP EURAUD EURNZD EURCAD EURCHF EURJPY GBPAUD GBPNZD GBPCAD GBPCHF GBPJPY ' +
  'AUDNZD AUDCAD AUDCHF AUDJPY NZDCAD NZDCHF NZDJPY CADCHF CADJPY CHFJPY').split(' '));
const NAMED = [
  ['XAUUSD', 'gold', `XAU ?\\/? ?USD${TAIL}|XAU|GOLD`], ['XAGUSD', 'other', `XAG ?\\/? ?USD${TAIL}|XAG|SILVER`],
  ['NAS100', 'indices', 'NAS ?100|US ?100|USTEC|NASDAQ(?: ?100)?'], ['US30', 'indices', 'US ?30|DJ ?30|DOW(?: JONES)?'],
  ['US500', 'indices', 'US ?500|SPX(?: ?500)?|S&P ?500|SP ?500'], ['GER40', 'indices', 'GER ?40|DE ?40|DAX(?: ?40)?'],
  ['UK100', 'indices', 'UK ?100|FTSE(?: ?100)?'], ['JP225', 'indices', 'JP ?225|NIKKEI(?: ?225)?'],
  ['BTCUSD', 'other', `BTC ?\\/? ?USDT?${TAIL}|BTC|BITCOIN`], ['ETHUSD', 'other', `ETH ?\\/? ?USDT?${TAIL}|ETH|ETHEREUM`],
  ['USOIL', 'other', `US ?OIL|WTI|XTI ?\\/? ?USD${TAIL}|CRUDE(?: OIL)?`],
].map(([sym, group, re]) => ({ sym, group, re: new RegExp(`(?<![A-Z\\d])(?:${re})(?![A-Z\\d])`, 'g') }));
const PAIR = new RegExp(`(?<![A-Z\\d])${CUR} ?\\/? ?${CUR}${TAIL}(?![A-Z\\d])`, 'g');
const groupOf = sym => FX.has(sym) ? 'forex' : (NAMED.find(m => m.sym === sym) || { group: 'other' }).group;

/* ---------- numbers ---------- */
const UNIT = '(?:PIPS?|POINTS?|PTS?|TICKS?|%|R\\b)';
const NUM = `(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d{1,2},\\d{4,5}|\\d{2,}(?:\\.\\d+)?|\\d\\.\\d+)(?!\\.?\\d)(?! ?${UNIT})`;
const SEP = '(?: ?(?:[\\/,|&-]|AND|THEN)? ?| ?\\n ?(?:[•*-]|\\d(?:\\)|\\.(?= )))? ?(?=[\\d.,]+ ?(?:\\n|$|;|\\()))';
const num = s => +(/^\d{1,2},\d{4,5}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, ''));
const nums = s => (s.match(new RegExp(NUM, 'g')) || []).map(num);

const clean = t => String(t || '').normalize('NFKC').replace(/[\uFE0F\u20E3\u200B-\u200F\u2060]/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'")
  .replace(/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]/gu, ' ').toUpperCase().replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();

/* Numbers that are never a price. Each rule is narrow on purpose: removing a real price would be worse than leaving noise in. */
const MON = '(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*';
const NOISE = [
  /(?<!TP |TARGET |PROFIT )\b1 ?: ?\d{1,2}(?:\.\d{1,2})?(?!\.?\d)/g, /\b(?:RR|R:R)\b[ :=-]{0,3}\d{1,2}(?:\.\d{1,2})?(?!\.?\d)/g,        // reward for the risk
  /\d+(?:\.\d+)? ?%/g, /\bRISK ?:? ?\d(?:\.\d{1,2})?(?!\.?\d)/g, /\(\+? ?\d+(?:\.\d+)? ?(?:PIPS?|POINTS?|PTS?)\)/g,                      // risk, and "(+100 pips)" beside a target
  /\bLOTS?(?: SIZE)?[^\d\n]{0,3}\d{1,2}(?:\.\d{1,2})?(?!\.?\d)/g, /(?<![\d.])\d{1,2}(?:\.\d{1,2})? ?LOTS?\b/g,                          // size
  /\b\d{1,2}[\/.-]\d{1,2}[\/.-](?:20)?\d{2}\b/g, new RegExp(`\\b\\d{1,2}(?:ST|ND|RD|TH)? ${MON}\\b(?: 20\\d{2}\\b)?|\\b${MON} \\d{1,2}(?:ST|ND|RD|TH)?\\b(?!\\.)`, 'g'),      // dates
  /\b\d{1,2}:\d{2}\b(?: ?(?:AM|PM|GMT|UTC|BST|EST))?/g, /\b\d{1,2} ?(?:MINS?|MINUTES?|HOURS?|HRS?)\b/g, /\b[MHDW]\d{1,2}\b/g,           // times
  /#\d+/g, /\bSIGNAL (?:NO\.? ?|NUMBER )?\d+\b/g,
];
/* Very wide limits: they only catch a number that cannot be this market at all. */
const LIMITS = { gold: [500, 20000], indices: [1000, 200000], forex: [0.3, 4], yen: [40, 500], other: [0, Infinity] };
const limitsOf = sym => sym.endsWith('JPY') ? LIMITS.yen : LIMITS[groupOf(sym)];
const WAITING = /\b(?:WHEN|ONCE|AFTER|IF|UNTIL)\b[^\n]*?\b(?:TP|TARGET) ?\d? ?(?:IS |GETS |HAS BEEN )?(?:HIT|REACHED)/g;
const CLAIM = /\b(?:TP|TARGET|TAKE ?PROFIT)S? ?\d? ?(?:IS |WAS )?(?:HIT|REACHED|SMASHED|DONE|SECURED)\b|\bHIT(?:TING)? (?:OUR |THE )?(?:TP|SL|TARGET|STOP)|\b(?:SL|STOP(?: ?LOSS)?) (?:WAS |GOT )?HIT\b|\bSTOPPED OUT\b|\+ ?\d+(?:\.\d+)? ?(?:PIPS?|POINTS?|PTS?|R\b)|\bIN PROFIT\b/;
const HEDGE = /\b(?:IF|MIGHT|MAYBE|LOOKING|WAIT|WAITING|WATCH|WATCHING|WOULD|COULD|LATER|NOT|DON'?T|SHOULD|AVOID|EARLIER|YESTERDAY)\b|\?/;
const BUY = /\b(?:BUY|BUYS|BUYING|LONG|LONGS)\b/, SELL = /\b(?:SELL|SELLS|SELLING|SHORT|SHORTS)\b/;
const SL = '\\b(?:S\\/L|SL|STOP ?LOSS|STOPS?)(?![A-Z])', TP = '\\b(?:T\\/P|TP|TAKE ?PROFITS?|TARGETS?|TGTS?)(?![A-Z])', NTH = '(?: ?\\d(?!\\d|[.,]\\d))?';
const GAP = '[^\\dA-Z]{0,6}(?:(?:AT|IS|TO) )?';

function read(raw, opts = {}) {
  let t = clean(raw);
  if (!t) return { kind: 'check', why: 'There is no text to read (a picture or a file on its own).' };
  const words = t.split(/\s+/).length;
  t = t.replace(/\b(?:LONG|SHORT)[ -]TERM\b/g, ' ').replace(WAITING, ' ');

  const syms = new Set();
  for (const m of NAMED) t = t.replace(m.re, () => { syms.add(m.sym); return ' ; '; });
  t = t.replace(PAIR, (all, a, b) => { if (!FX.has(a + b)) return all; syms.add(a + b); return ' ; '; });
  for (const re of NOISE) t = t.replace(re, ' ');

  let order = null;
  t = t.replace(/\b(BUY|SELL) (LIMIT|STOP)\b(?! ?LOSS)/g, (_, side, kind) => { order = kind.toLowerCase(); return side; });
  if (!order && /\bLIMITS?\b/.test(t)) order = 'limit';
  if (!order && /\b(?:NOW|MARKET|CMP|INSTANT)\b/.test(t)) order = 'market';

  // Take the stop and targets out first; what is left can only be the entry.
  const stops = [], targets = [], inPips = new RegExp(`(?:${SL}|${TP})${NTH}${GAP}\\d+(?:\\.\\d+)? ?${UNIT}`).test(t);
  let rest = t.replace(new RegExp(`${TP}${NTH}${GAP}(?:\\d(?:\\)|\\.(?= )) ?)?(${NUM}(?:${SEP}${NUM})*)`, 'g'), (_, list) => { targets.push(...nums(list)); return ' ; '; });
  rest = rest.replace(new RegExp(`${SL}${GAP}(${NUM})`, 'g'), (_, n) => { stops.push(num(n)); return ' ; '; });
  const RANGE = `(${NUM})(?: ?(?:-|\\/|TO|AND|~) ?(${NUM}))?`;
  let found = [...rest.matchAll(new RegExp(`\\b(?:ENTRY(?: ZONE| PRICE)?|ENTRIES|ENTER|ZONE|AREA|EP)(?![A-Z])${NTH}[^\\d]{0,14}?${RANGE}`, 'g'))];
  const labelled = found.length > 0;
  if (!labelled) found = [...rest.matchAll(new RegExp(`(?<![A-Z\\d.,])${RANGE}`, 'g'))];
  const prices = found.flatMap(m => [m[1], m[2]].filter(Boolean).map(num));
  const entry = prices.length ? [Math.min(...prices), Math.max(...prices)] : null;

  const buy = BUY.test(t), sell = SELL.test(t), side = buy && !sell ? 'buy' : sell && !buy ? 'sell' : null;
  const priced = stops.length > 0 || targets.length > 0, claim = CLAIM.test(t), sym = syms.size === 1 ? [...syms][0] : syms.size ? null : opts.market || null;
  const check = why => ({ kind: 'check', why });

  /* ---------- a signal? ---------- */
  if ((buy || sell) && (priced || syms.size || entry || order === 'market')) {
    if (claim) return priced && entry ? check('It reads like a result and a new signal at the same time.') : { kind: 'claim' };
    if (!priced && HEDGE.test(t)) return entry ? check('It reads like a comment about a trade, not a clear signal.') : { kind: 'chat' };
    if (!priced && (words > 12 || !(entry || order === 'market'))) return entry ? check('It names a price but no stop or target, in a long message.') : { kind: 'chat' };
    if (!side) return check('It says both buy and sell.');
    if (syms.size > 1) return check('It names more than one market.');
    if (!sym) return check('It does not say which market.');
    if (inPips) return check('The stop or target is given in pips, not as a price.');
    if (stops.length > 1) return check('It gives more than one stop.');
    if (!labelled && found.length > 1) return check('There is more than one price that could be the entry.');
    const stop = stops.length ? stops[0] : null, goals = [...new Set(targets)].sort((a, b) => side === 'buy' ? a - b : b - a);
    const all = [...(entry || []), ...(stop == null ? [] : [stop]), ...goals], mid = entry ? entry[0] : all[Math.floor(all.length / 2)];
    const odd = all.find(p => !(Math.abs(p / mid - 1) < 0.15));
    if (odd != null) return check(`A price does not fit with the others: ${odd}.`);
    const [least, most] = limitsOf(sym), wild = all.find(p => p < least || p > most);
    if (wild != null) return check(`${wild} cannot be a price for ${sym}.`);
    const up = side === 'buy' ? 1 : -1, lo = entry && entry[0], hi = entry && entry[1];
    if (stop != null && entry && (side === 'buy' ? stop >= lo : stop <= hi)) return check('The stop is on the wrong side of the entry.');
    if (entry && goals.some(g => side === 'buy' ? g <= hi : g >= lo)) return check('A target is on the wrong side of the entry.');
    if (stop != null && goals.some(g => (g - stop) * up <= 0)) return check('The stop and a target are the wrong way round.');
    return { kind: 'signal', sym, group: groupOf(sym), side, order, entry, stop, targets: goals };
  }

  /* ---------- an instruction about a signal already posted? ---------- */
  if (claim) return { kind: 'claim' };
  if (words <= 25 && !HEDGE.test(t)) {
    if (/\b(?:CANCEL|CANCELLED|DELETE|INVALID|INVALIDATED)\b/.test(t)) return { kind: 'update', action: 'cancel' };
    if (/\bCLOSE\b/.test(t)) return { kind: 'update', action: /\b(?:HALF|PARTIALS?|SOME|TP ?1)\b/.test(t) || /%/.test(clean(raw)) ? 'close part' : 'close' };
    if (/\b(?:BE|B\/E|BREAK ?-?EVEN)\b/.test(t) && /\b(?:MOVE|SL|STOPS?|SET|PUT|RISK)\b/.test(t) || /\b(?:SL|STOP(?: ?LOSS)?) (?:TO |AT )(?:ENTRY|BE)\b/.test(t)) return { kind: 'update', action: 'stop to entry' };
    if (inPips) return check('A stop or target is given in pips, not as a price.');
    if (stops.length === 1 && !targets.length && /\b(?:MOVE|TRAIL|NEW|CHANGE|TO)\b/.test(t)) return { kind: 'update', action: 'move stop', stop: stops[0] };
    if (priced && stops.length < 2) return { kind: 'update', action: 'details', stop: stops.length ? stops[0] : null, targets: [...new Set(targets)] };
  }
  return priced ? check('It has a stop or a target, but not whether to buy or sell.') : { kind: 'chat' };
}

/* ---------- the whole log ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/* Later information may fill a blank (counted from when it was posted) but can never replace what was first posted. */
function fillBlanks(sig, r, t) {
  const add = {};
  if (!sig.entry && r.entry) add.entry = r.entry;
  if (sig.stop == null && r.stop != null) add.stop = r.stop;
  if (!sig.targets.length && r.targets && r.targets.length) add.targets = r.targets;
  if (!Object.keys(add).length) return;
  const up = sig.side === 'buy' ? 1 : -1, next = { ...sig, ...add }, ref = next.entry ? next.entry[0] : null, all = [next.stop, ...next.targets].filter(p => p != null);
  if (ref != null && all.some(p => !(Math.abs(p / ref - 1) < 0.15))) return;
  if (next.stop != null && next.targets.some(g => (g - next.stop) * up <= 0)) return;
  if (ref != null && next.stop != null && (ref - next.stop) * up <= 0) return;
  Object.assign(sig, add); sig.late.push({ t, what: Object.keys(add) });
}
function assemble(events, opts = {}) {
  const posts = new Map(), signals = [], check = [], counts = { posts: 0, edits: 0, signals: 0, updates: 0, claims: 0, chat: 0, check: 0 };
  const flag = (p, t, why, text) => { p.check = { chat: p.chat, id: p.id, t, why, text }; };
  // Telegram retries a failed delivery, so an edit or a reply can reach us before the post it belongs to. Go by when things happened, posts before edits.
  const at = e => e.k === 'edit' ? e.e || e.t : e.t;
  for (const e of [...events].sort((a, b) => at(a) - at(b) || (a.k === 'edit') - (b.k === 'edit') || (a.chat === b.chat ? a.id - b.id : 0))) {
    const key = e.chat + ':' + e.id, first = !posts.has(key), t = e.k === 'edit' ? e.e || e.t : e.t;
    const p = first ? { chat: e.chat, id: e.id, reply: e.reply || null, sig: null, check: null } : posts.get(key);
    if (first) { posts.set(key, p); counts.posts++; }
    if (e.k === 'edit') counts.edits++;
    const r = read(e.text, { market: (opts.markets || {})[e.chat] });
    if (p.sig) {                                               // an edit to a signal: the first version stands
      p.sig.edited = true;
      if (r.kind !== 'signal') continue;
      const s = p.sig, moved = ['sym', 'side', 'entry', 'stop', 'targets'].filter(k => { const was = s.first[k], blank = was == null || (Array.isArray(was) && !was.length); return !blank && !same(was, r[k]); });
      if (moved.length) s.changed = [...new Set([...s.changed, ...moved])]; else fillBlanks(s, r, t);
      continue;
    }
    p.check = null;
    if (r.kind === 'signal') {                                 // a post edited INTO a signal counts from the edit, not from the post
      const { kind, ...d } = r;
      p.sig = { chat: e.chat, id: e.id, t, ...d, first: { sym: d.sym, side: d.side, entry: d.entry, stop: d.stop, targets: d.targets }, late: [], edited: false, changed: [], updates: [], forwarded: !!e.fwd, text: e.text,
        ...(e.via === 'forward' && { via: 'forward', seenAfter: Math.max(0, e.got - e.t) }) };      // how long after posting we first saw it: an edit before then cannot be noticed
      signals.push(p.sig);
    } else if (r.kind === 'update') {
      let up = p.reply, seen = 0, root = null;
      while (up && seen++ < 20) { const q = posts.get(e.chat + ':' + up); if (!q) break; if (q.sig) { root = q.sig; break; } up = q.reply; }
      if (!root) flag(p, t, e.via === 'forward' ? 'It is about a trade, but Telegram does not say which one when a post is forwarded.' : 'It is about a trade, but it is not a reply, so I cannot tell which one.', e.text);
      else if (r.action === 'details') { counts.updates++; fillBlanks(root, r, t); } else { counts.updates++; const { kind, ...u } = r; root.updates.push({ t, id: e.id, ...u }); }
    } else if (r.kind === 'check') {
      if (e.text) flag(p, t, r.why, e.text); else if (e.media === 'photo') flag(p, t, 'It is a picture with no words, so I cannot read it.', ''); else counts.chat++;
    } else if (r.kind === 'claim') counts.claims++; else counts.chat++;
  }
  for (const p of posts.values()) if (p.check) check.push(p.check);
  signals.sort((a, b) => a.t - b.t); check.sort((a, b) => a.t - b.t);      // forwards can arrive in any order
  counts.signals = signals.length; counts.check = check.length;
  return { signals, check, counts };
}

module.exports = { read, assemble, clean };
