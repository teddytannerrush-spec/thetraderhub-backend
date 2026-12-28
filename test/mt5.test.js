// End-to-end test of the MT5 link routes against the in-memory store.
// Run: node test/mt5.test.js   (no Firebase, no network beyond localhost)
const assert = require('assert');
const express = require('express');
const { createMt5Router } = require('../routes/mt5');
const { memory } = require('../utils/mt5Store');

let clock = Date.UTC(2026, 10, 16, 12);
const fakeAuth = (req, res, next) => { const u = req.get('x-test-uid'); if (!u) return res.status(401).json({ error: 'no' }); req.uid = u; next(); };
const app = express(); app.use(express.json());
app.use('/api/mt5', createMt5Router({ store: memory(), requireAuth: fakeAuth, now: () => clock }));

const D = (o) => ({ order: 0, position: 0, symbol: '', volume: 0, price: 0, sl: 0, tp: 0, profit: 0, commission: 0, swap: 0, fee: 0, ...o });
const acct = (balance, extra = {}) => ({ login: 5551234, server: 'Broker-Live3', company: 'Example Broker Ltd', currency: 'GBP', mode: 'real', balance, equity: balance, leverage: 100, eaVersion: 1, ...extra });
const t0 = Date.UTC(2026, 10, 10, 8);
const deposit = D({ ticket: 1, time: t0, type: 2, entry: 0, profit: 10000 });
const buyIn = D({ ticket: 2, order: 20, position: 20, time: t0 + 3600e3, type: 0, entry: 0, symbol: 'XAUUSD', volume: 0.5, price: 4100, sl: 4090, commission: -7 });
const buyOut = D({ ticket: 3, order: 21, position: 20, time: t0 + 7200e3, type: 1, entry: 1, symbol: 'XAUUSD', volume: 0.5, price: 4120, profit: 200 });
const sellIn = D({ ticket: 4, order: 30, position: 30, time: t0 + 9000e3, type: 1, entry: 0, symbol: 'EURUSD', volume: 1, price: 1.16, commission: -5 });
const sellOut = D({ ticket: 5, order: 31, position: 30, time: t0 + 9900e3, type: 0, entry: 1, symbol: 'EURUSD', volume: 1, price: 1.163, profit: -300, swap: -1.5 });

const srv = app.listen(0, async () => {
  const base = `http://127.0.0.1:${srv.address().port}/api/mt5`;
  const call = async (method, path, { uid, key, body } = {}) => {
    const h = { 'content-type': 'application/json' };
    if (uid) h['x-test-uid'] = uid; if (key) h['x-link-key'] = key;
    const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const ingest = (key, body) => { clock += 5000; return call('POST', '/ingest', { key, body }); };
  const results = [];
  const check = (name, fn) => { try { fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ' :: ' + e.message); } };

  let r = await call('POST', '/ingest', { body: { account: acct(1) } });
  check('ingest without a key is refused', () => assert.strictEqual(r.status, 401));
  r = await call('POST', '/key', {});
  check('making a key needs sign-in', () => assert.strictEqual(r.status, 401));

  const keyA = (await call('POST', '/key', { uid: 'alice' })).body.key;
  check('key format', () => assert.match(keyA, /^tth_[A-Za-z0-9_-]{32}$/));
  r = await call('GET', '/status', { uid: 'alice' });
  check('status shows only the last 4 characters', () => { assert.strictEqual(r.body.key.hint, keyA.slice(-4)); assert.ok(!JSON.stringify(r.body).includes(keyA)); });

  r = await ingest(keyA, { account: acct(10193), deals: [deposit, buyIn, buyOut] });
  check('first ingest stores 3 deals', () => { assert.strictEqual(r.status, 200); assert.strictEqual(r.body.added, 3); });
  check('balance adds up -> history complete', () => { assert.strictEqual(r.body.account.historyComplete, true); assert.strictEqual(r.body.account.unexplained, 0); });

  r = await ingest(keyA, { account: acct(10193), deals: [deposit, buyIn, buyOut] });
  check('re-sending is harmless (duplicates ignored)', () => { assert.strictEqual(r.body.added, 0); assert.strictEqual(r.body.duplicates, 3); assert.strictEqual(r.body.account.historyComplete, true); });

  // The account really lost 306.50 on EURUSD, but the trader's add-on leaves that trade out.
  r = await ingest(keyA, { account: acct(9886.5), deals: [] });
  check('a hidden losing trade is caught', () => { assert.strictEqual(r.body.account.historyComplete, false); assert.strictEqual(r.body.account.unexplained, -306.5); });
  r = await ingest(keyA, { account: acct(9886.5), deals: [sellIn, sellOut] });
  check('sending it clears the flag', () => { assert.strictEqual(r.body.added, 2); assert.strictEqual(r.body.account.historyComplete, true); });

  r = await call('POST', '/ingest', { key: keyA, body: { account: acct(9886.5), deals: [] } });
  check('two sends within 3s are throttled', () => assert.strictEqual(r.status, 429));

  r = await ingest(keyA, { account: acct(9886.5), deals: [D({ ticket: 9, time: t0, type: 0, entry: 0, symbol: '<script>' }), { ticket: 'x' }] });
  check('malformed deals are rejected, not stored', () => { assert.strictEqual(r.body.rejected, 2); assert.strictEqual(r.body.added, 0); });
  r = await ingest(keyA, { account: acct(1, { mode: 'live' }) });
  check('unknown account mode is refused', () => assert.strictEqual(r.status, 400));
  r = await ingest(keyA, { account: acct(1, { eaVersion: 0 }) });
  check('outdated add-on is refused', () => assert.strictEqual(r.status, 400));
  r = await ingest(keyA, { account: acct(1), deals: Array.from({ length: 251 }, (_, i) => D({ ticket: 1000 + i, time: t0, type: 2 })) });
  check('more than 250 deals per send is refused', () => assert.strictEqual(r.status, 413));

  r = await call('GET', '/positions', { uid: 'alice' });
  check('two closed positions, deposit excluded', () => assert.strictEqual(r.body.positions.length, 2));
  const [gold, eur] = r.body.positions;
  check('gold long: entry, exit, stop, net profit', () => { assert.strictEqual(gold.side, 'long'); assert.strictEqual(gold.entry, 4100); assert.strictEqual(gold.exit, 4120); assert.strictEqual(gold.stop, 4090); assert.strictEqual(gold.profit, 193); assert.strictEqual(gold.mode, 'real'); });
  check('eurusd short without a stop: stop is null', () => { assert.strictEqual(eur.side, 'short'); assert.strictEqual(eur.stop, null); assert.strictEqual(eur.profit, -306.5); });

  const keyB = (await call('POST', '/key', { uid: 'bob' })).body.key;
  check('balance before each trade', () => { assert.strictEqual(gold.balanceBefore, 10000); assert.strictEqual(eur.balanceBefore, 10193); });
  check('price-only profit leaves fees out', () => { assert.strictEqual(gold.gross, 200); assert.strictEqual(eur.gross, -300); });
  check('no stop on the exit is null, not zero', () => { assert.strictEqual(gold.stopEnd, null); assert.strictEqual(gold.opens, 1); });
  {
    const { positions } = require('../routes/mt5'), acc = [{ id: 'a', mode: 'demo', currency: 'GBP' }], P = (...ds) => positions(ds.map(d => ({ ...d, accountId: 'a' })), acc)[0];
    const i = D({ ticket: 10, position: 9, time: t0, type: 0, entry: 0, symbol: 'XAUUSD', volume: 1, price: 4000, sl: 3990 }), o = (ticket, volume, sl) => D({ ticket, position: 9, time: t0 + ticket, type: 1, entry: 1, symbol: 'XAUUSD', volume, price: 4001, sl });
    check('stop at closing is passed on', () => assert.strictEqual(P(i, o(11, 1, 3980)).stopEnd, 3980));
    check('several exits on a buy: the lowest stop', () => assert.strictEqual(P(i, o(11, 0.5, 3985), o(12, 0.5, 4000)).stopEnd, 3985));
    check('several exits on a sell: the highest stop', () => assert.strictEqual(P({ ...i, type: 1, sl: 4010 }, { ...o(11, 0.5, 4020), type: 0 }, { ...o(12, 0.5, 4000), type: 0 }).stopEnd, 4020));
    check('a missing stop on one exit is ignored', () => assert.strictEqual(P(i, o(11, 0.5, 0), o(12, 0.5, 3995)).stopEnd, 3995));
  }
  r = await call('GET', '/positions', { uid: 'bob' });
  check("bob cannot see alice's trades", () => { assert.strictEqual(r.body.positions.length, 0); assert.strictEqual(r.body.accounts.length, 0); });
  r = await ingest(keyB, { account: acct(10193), deals: [deposit] });
  check("bob's key writes only to bob, even with the same MT5 login", async () => {
    assert.strictEqual(r.body.added, 1);
  });
  r = await call('GET', '/positions', { uid: 'alice' });
  check("alice's data untouched by bob's send", () => assert.strictEqual(r.body.accounts[0].dealCount, 5));

  const keyA2 = (await call('POST', '/key', { uid: 'alice' })).body.key;
  r = await ingest(keyA, { account: acct(9886.5) });
  check('making a new key kills the old one', () => assert.strictEqual(r.status, 401));
  r = await ingest(keyA2, { account: acct(9886.5) });
  check('the new key works', () => assert.strictEqual(r.status, 200));

  r = await call('DELETE', '/key?deleteData=1', { uid: 'alice' });
  r = await call('GET', '/status', { uid: 'alice' });
  check('unlink + delete removes key, accounts and trades', () => { assert.strictEqual(r.body.key, null); assert.strictEqual(r.body.accounts.length, 0); });
  r = await ingest(keyA2, { account: acct(1) });
  check('revoked key stops working', () => assert.strictEqual(r.status, 401));
  r = await call('GET', '/positions', { uid: 'bob' });
  check("bob's data survives alice deleting hers", () => assert.strictEqual(r.body.accounts[0].dealCount, 1));

  console.log(results.join('\n'));
  console.log(`\n${results.filter(x => x.startsWith('PASS')).length}/${results.length} passed`);
  srv.close();
  process.exit(results.some(x => x.startsWith('FAIL')) ? 1 : 0);
});
