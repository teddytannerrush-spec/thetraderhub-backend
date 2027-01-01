// The ticket alerts, against a practice Firestore on this computer and a pretend Telegram.
// Start the Firestore emulator (project demo-tth), then: FIRESTORE_EMULATOR_HOST=127.0.0.1:8391 node test/tickets.test.js
if (!/^127\.0\.0\.1:/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) { console.error('Set FIRESTORE_EMULATOR_HOST. This test never touches the real database.'); process.exit(1); }
const assert = require('assert'), http = require('http'), express = require('express'), { initializeApp } = require('firebase-admin/app'), { getFirestore } = require('firebase-admin/firestore'), { createTicketWatch } = require('../services/ticketWatch');
const d = getFirestore(initializeApp({ projectId: 'demo-tth' })), MIN = 60e3; let n = 0; const ok = m => { n++; console.log('ok', m); };
(async () => {
  for (const c of ['tickets', 'ticketWatch']) for (const x of (await d.collection(c).get()).docs) await x.ref.delete();
  let clock = Date.now(), sent = [], tg = true; const w = createTicketWatch({ db: () => d, tell: async t => { if (tg) sent.push(t); return tg; }, requireAuth: (q, r, next) => (q.headers.authorization ? next() : r.status(401).end()), now: () => clock, settle: 5 });
  const put = (id, kind, talk = 1, state = 'new') => d.doc('tickets/' + id).set({ uid: 'ann', by: 'Ann Secret', kind, state, talk: Array.from({ length: talk }, () => ({ who: 'me', text: 'my private words', at: 1 })) });
  await w.look(); assert.equal(sent.length, 0); ok('nothing waiting, no message');
  await put('a', 'broken'); await w.look(); assert.equal(sent.length, 1); assert(/1 person says something is broken/.test(sent[0]) && /#help/.test(sent[0]) && !/Ann|private/.test(sent[0])); await w.look(); assert.equal(sent.length, 1); ok('one ticket, one message, nothing personal in it');
  clock += MIN; await put('b', 'idea'); await w.look(); assert.equal(sent.length, 1); clock += 5 * MIN; await w.look(); assert.equal(sent.length, 2); assert(/1 person has an idea/.test(sent[1]) && !/Still/.test(sent[1])); ok('more are held for five minutes');
  await put('a', 'broken', 3); clock += 6 * MIN; await w.look(); assert.equal(sent.length, 3); ok('writing again counts');
  clock += 25 * 60 * MIN; await w.look(); assert.equal(sent.length, 4); assert(/^Still waiting/.test(sent[3])); await w.look(); assert.equal(sent.length, 4); ok('a reminder after a day, once');
  await put('a', 'broken', 3, 'done'); await put('b', 'idea', 1, 'seen'); clock += 48 * 60 * MIN; await w.look(); assert.equal(sent.length, 4); assert.deepEqual((await d.doc('ticketWatch/state').get()).data().told, []); ok('quiet once answered');
  tg = false; await put('c', 'stuck'); await w.look(); assert.equal(sent.length, 4); tg = true; await w.look(); assert.equal(sent.length, 5); assert(/1 person needs help/.test(sent[4])); ok('if Telegram is down it tries again');
  const s = http.createServer(express().use('/t', w.router)).listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r)); const u = `http://127.0.0.1:${s.address().port}/t/nudge`; clock += 6 * MIN; await put('e', 'stuck'); assert.equal((await fetch(u, { method: 'POST' })).status, 401); assert.equal((await fetch(u, { method: 'POST', headers: { authorization: 'x' } })).status, 202); for (let i = 0; i < 60 && sent.length < 6; i++) await new Promise(r => setTimeout(r, 50)); assert.equal(sent.length, 6); s.close(); ok('the page can wake it, a stranger cannot');
  { // the real recorder, joined up as server.js does it, with a pretend Telegram
    const got = [], tgm = http.createServer((q, r) => { let b = ''; q.on('data', x => { b += x; }).on('end', () => { got.push([q.url, JSON.parse(b)]); r.setHeader('content-type', 'application/json'); r.end('{"ok":true,"result":{}}'); }); }).listen(0, '127.0.0.1'); await new Promise(r => tgm.once('listening', r));
    const { createRecorder } = require('../routes/recorder'), make = token => createRecorder({ token, api: 'http://127.0.0.1:' + tgm.address().port, url: '', store: { state: async () => ({ helpers: [42] }) } });
    await d.doc('ticketWatch/state').delete(); const real = createTicketWatch({ db: () => d, tell: make('1:x').alert, requireAuth: () => {} }); assert.equal(await real.look(), true); assert.equal(got.length, 1); assert(/sendMessage$/.test(got[0][0]) && got[0][1].chat_id === 42 && /need help/.test(got[0][1].text)); assert.equal(await make('').alert('x'), false); assert.throws(() => createTicketWatch({ db: () => d })); tgm.close(); ok('joined to the real bot code');
  }
  console.log(n + ' of 9 ok'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
