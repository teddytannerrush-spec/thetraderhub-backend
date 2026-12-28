// MT5 linking without a password.
//
// The trader runs our add-on (an MT5 Expert Advisor) in their own terminal. It reads
// their deal history and posts it here with a personal link key. We never receive,
// see or store a broker password, and nothing here can place a trade.
//
//   POST   /api/mt5/key        signed in   make a new link key (shown once; replaces the old one)
//   DELETE /api/mt5/key        signed in   revoke the key; ?deleteData=1 also deletes linked trades
//   GET    /api/mt5/status     signed in   key hint + linked accounts with their honesty checks
//   GET    /api/mt5/positions  signed in   closed positions built from the deals, for the journal
//   POST   /api/mt5/ingest     link key    the add-on sends account snapshot + deals
//
// Honesty: the add-on sends the account's whole history, deposits included. If the
// stored deals add up to the balance MT5 reports, nothing has been left out. If they
// do not, the account is shown as "history incomplete". This catches omission; it
// cannot catch a forged add-on, which is why the site says "Linked", not "Verified".

const express = require('express');
const crypto = require('crypto');
const { amountOf } = require('../utils/mt5Store');

const EA_VERSION_MIN = 1;
const MAX_DEALS = 250;            // per request; keeps a batch under the server's 100 kB JSON limit
const MIN_GAP_MS = 3000;          // per key, between ingests
const MODES = ['demo', 'contest', 'real'];
const DEAL_BUY = 0, DEAL_SELL = 1;
const ENTRY_IN = 0, ENTRY_OUT = 1, ENTRY_INOUT = 2, ENTRY_OUT_BY = 3;

const hash = key => crypto.createHash('sha256').update(key).digest('hex');
const newKey = () => 'tth_' + crypto.randomBytes(24).toString('base64url');

/* ---------- validation: take only known fields, reject anything malformed ---------- */
const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const num = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e12;
const str = (v, max, re) => typeof v === 'string' && v.length > 0 && v.length <= max && (!re || re.test(v));

function cleanAccount(a) {
  if (!a || typeof a !== 'object') return 'account missing';
  if (!int(a.login, 1, Number.MAX_SAFE_INTEGER)) return 'account.login';
  if (!str(a.server, 80)) return 'account.server';
  if (!str(a.company, 120)) return 'account.company';
  if (!str(a.currency, 8, /^[A-Za-z]{3,8}$/)) return 'account.currency';
  if (!MODES.includes(a.mode)) return 'account.mode';
  if (!num(a.balance) || !num(a.equity)) return 'account.balance/equity';
  if (!int(a.leverage, 0, 1e7)) return 'account.leverage';
  if (!int(a.eaVersion, EA_VERSION_MIN, 1000)) return 'account.eaVersion (update the add-on)';
  return { login: a.login, server: a.server, company: a.company, currency: a.currency.toUpperCase(), mode: a.mode, balance: a.balance, equity: a.equity, leverage: a.leverage, eaVersion: a.eaVersion };
}

function cleanDeal(d, now) {
  if (!d || typeof d !== 'object') return null;
  const t = d.time;
  if (!int(d.ticket, 1, Number.MAX_SAFE_INTEGER) || !int(t, Date.UTC(2000, 0, 1), now + 864e5)) return null;
  if (!int(d.type, 0, 30) || !int(d.entry, 0, 3)) return null;
  if (!int(d.position, 0, Number.MAX_SAFE_INTEGER) || !int(d.order, 0, Number.MAX_SAFE_INTEGER)) return null;
  for (const k of ['volume', 'price', 'sl', 'tp', 'profit', 'commission', 'swap', 'fee']) if (!num(d[k])) return null;
  if (d.symbol !== '' && !str(d.symbol, 32, /^[A-Za-z0-9._#+\-/!$]+$/)) return null;
  return { ticket: d.ticket, order: d.order, position: d.position, time: t, type: d.type, entry: d.entry, symbol: d.symbol,
    volume: d.volume, price: d.price, sl: d.sl, tp: d.tp, profit: d.profit, commission: d.commission, swap: d.swap, fee: d.fee };
}

/* ---------- the honesty check ---------- */
function summarise(a) {
  const diff = Math.round((a.reportedBalance - a.sumAmounts) * 100) / 100;
  const tol = 0.05 + Math.abs(a.reportedBalance) * 1e-6;
  return {
    id: a.id, login: a.login, server: a.server, company: a.company, currency: a.currency, mode: a.mode,
    balance: a.reportedBalance, equity: a.reportedEquity, dealCount: a.dealCount,
    firstDealTime: a.firstDealTime, lastDealTime: a.lastDealTime, firstSeen: a.firstSeen, lastSeen: a.lastSeen, eaVersion: a.eaVersion,
    historyComplete: Math.abs(diff) <= tol,
    unexplained: Math.abs(diff) <= tol ? 0 : diff,     // balance the stored deals do not account for
  };
}

/* ---------- deals -> closed positions ---------- */
function positions(deals, accounts) {
  const byAcc = new Map(accounts.map(a => [a.id, a]));
  const groups = new Map();
  // The balance just before each deal: the running total of everything earlier, deposits included.
  const before = new Map(), running = new Map();
  for (const d of [...deals].sort((a, b) => a.time - b.time || a.ticket - b.ticket)) {
    const b = running.get(d.accountId) || 0;
    before.set(d, Math.round(b * 100) / 100); running.set(d.accountId, b + amountOf(d));
  }
  for (const d of deals) {
    if (d.position === 0 || (d.type !== DEAL_BUY && d.type !== DEAL_SELL)) continue;   // balance operations are not trades
    const k = d.accountId + ':' + d.position;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const out = [];
  for (const [k, ds] of groups) {
    ds.sort((a, b) => a.time - b.time || a.ticket - b.ticket);
    const ins = ds.filter(d => d.entry === ENTRY_IN), outs = ds.filter(d => d.entry === ENTRY_OUT || d.entry === ENTRY_OUT_BY);
    if (!ins.length || !outs.length) continue;                                         // still open, or history starts mid-trade
    const vIn = ins.reduce((s, d) => s + d.volume, 0), vOut = outs.reduce((s, d) => s + d.volume, 0);
    const reversed = ds.some(d => d.entry === ENTRY_INOUT);
    if (!reversed && vOut + 1e-9 < vIn) continue;                                      // partly closed: wait for the rest
    const avg = list => list.reduce((s, d) => s + d.price * d.volume, 0) / list.reduce((s, d) => s + d.volume, 0);
    const acc = byAcc.get(ds[0].accountId) || {};
    const sl = (ins.find(d => d.sl > 0) || {}).sl || null;
    // MT5 writes the stop as it stood at closing on each exit. With several exits, keep the one furthest from the entry.
    const long = ins[0].type === DEAL_BUY, ends = outs.map(d => d.sl).filter(x => x > 0);
    const stopEnd = ends.length ? Math[long ? 'min' : 'max'](...ends) : null;
    out.push({
      id: k, accountId: ds[0].accountId, login: ds[0].login, mode: acc.mode || null, currency: acc.currency || null,
      symbol: ins[0].symbol, side: ins[0].type === DEAL_BUY ? 'long' : 'short',
      openTime: ins[0].time, closeTime: outs[outs.length - 1].time, volume: Math.round(vIn * 100) / 100,
      entry: avg(ins), exit: avg(outs), stop: sl, reversed,
      stopEnd, opens: ins.length, balanceBefore: before.get(ins[0]),
      gross: Math.round(outs.reduce((s, d) => s + d.profit, 0) * 100) / 100,          // price movement only, no fees
      profit: Math.round(ds.reduce((s, d) => s + amountOf(d), 0) * 100) / 100,
    });
  }
  return out.sort((a, b) => a.closeTime - b.closeTime);
}

function createMt5Router({ store, requireAuth, now = () => Date.now() }) {
  const router = express.Router();
  const lastIngest = new Map();
  const fail = (res, err) => res.status(err.status || 500).json({ error: err.status === 503 ? 'Linking is unavailable right now.' : 'Something went wrong.' });

  router.post('/key', requireAuth, async (req, res) => {
    try {
      const key = newKey();
      await store.createKey(req.uid, hash(key), key.slice(-4), now());
      res.json({ key, hint: key.slice(-4), note: 'Shown once. We keep only a fingerprint of it and cannot show it again.' });
    } catch (e) { console.error('[MT5] key:', e.message); fail(res, e); }
  });

  router.delete('/key', requireAuth, async (req, res) => {
    try {
      await store.revokeKey(req.uid);
      if (req.query.deleteData === '1') await store.deleteAll(req.uid);
      res.json({ success: true, deletedData: req.query.deleteData === '1' });
    } catch (e) { console.error('[MT5] revoke:', e.message); fail(res, e); }
  });

  router.get('/status', requireAuth, async (req, res) => {
    try {
      const [key, accounts] = await Promise.all([store.keyInfo(req.uid), store.listAccounts(req.uid)]);
      res.json({ key, accounts: accounts.map(summarise) });
    } catch (e) { console.error('[MT5] status:', e.message); fail(res, e); }
  });

  router.get('/positions', requireAuth, async (req, res) => {
    try {
      const [accounts, deals] = await Promise.all([store.listAccounts(req.uid), store.listDeals(req.uid)]);
      res.json({ accounts: accounts.map(summarise), positions: positions(deals, accounts) });
    } catch (e) { console.error('[MT5] positions:', e.message); fail(res, e); }
  });

  router.post('/ingest', async (req, res) => {
    const key = req.get('X-Link-Key') || '';
    if (!/^tth_[A-Za-z0-9_-]{32}$/.test(key)) return res.status(401).json({ error: 'Missing or malformed link key.' });
    const h = hash(key), t = now();
    const gap = t - (lastIngest.get(h) || 0);
    if (gap < MIN_GAP_MS) return res.status(429).json({ error: 'Too fast.', retryAfterMs: MIN_GAP_MS - gap });
    lastIngest.set(h, t);
    try {
      const uid = await store.uidForKey(h);
      if (!uid) return res.status(401).json({ error: 'This link key is not valid. Create a new one on the site.' });
      const account = cleanAccount(req.body && req.body.account);
      if (typeof account === 'string') return res.status(400).json({ error: 'Invalid ' + account });
      const raw = Array.isArray(req.body.deals) ? req.body.deals : [];
      if (raw.length > MAX_DEALS) return res.status(413).json({ error: `At most ${MAX_DEALS} deals per request.` });
      const deals = raw.map(d => cleanDeal(d, t));
      const bad = deals.filter(d => !d).length;
      const r = await store.ingest(uid, account, deals.filter(Boolean), t);
      res.json({ success: true, added: r.added, duplicates: r.duplicates, rejected: bad, account: summarise(r.account), maxDeals: MAX_DEALS, minGapMs: MIN_GAP_MS });
    } catch (e) { console.error('[MT5] ingest:', e.message); fail(res, e); }
  });

  return router;
}

module.exports = { createMt5Router, positions, summarise };
