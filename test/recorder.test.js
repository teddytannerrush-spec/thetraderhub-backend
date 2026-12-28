// The always-on recorder against a pretend Telegram that behaves like the real one: one post at a time, sent again until we say "got it".
// Run: node test/recorder.test.js   (nothing leaves this computer)
//      node test/recorder.test.js fake        the Firestore code against a small strict stand-in for Firestore
//      node test/recorder.test.js firestore   the same against the Firestore emulator (needs FIRESTORE_EMULATOR_HOST)
const assert = require('assert'), http = require('http'), express = require('express');
const { createRecorder, keyFor, markSeen } = require('../routes/recorder');
const stores = require('../utils/recorderStore');
const TOKEN = '123456789:' + 'A'.repeat(20) + '_madeupcodeforatest', T = Math.floor(Date.now() / 1000), sleep = ms => new Promise(r => setTimeout(r, ms));
const real = process.argv[2] === 'firestore';
if (real) {
  assert(/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''), 'Only ever run this against the emulator');
  const { initializeApp } = require('firebase-admin/app'), { getFirestore } = require('firebase-admin/firestore');
  const db = getFirestore(initializeApp({ projectId: 'demo-recorder-' + process.pid })); db.settings({ ignoreUndefinedProperties: true });
  require('../utils/firebase').getDb = () => db;
}
const fake = process.argv[2] === 'fake';
if (fake) require('../utils/firebase').getDb = require('./fakeFirestore').db;
const inner = real || fake ? stores.firestore() : stores.memory(); let down = false;
const store = Object.fromEntries(['state', 'commit', 'latest', 'since'].map(k => [k, (...a) => { if (down) throw new Error('storage is down'); return inner[k](...a); }]));

const sent = []; let hook = { url: '' }, adminsDown = false, adminIds = [77], clock = 0, waiting = 0, refuse = false, log = '';
for (const k of ['log', 'warn', 'error']) { const was = console[k]; console[k] = (...a) => { log += a.join(' ') + '\n'; if (!String(a[0]).startsWith('[Recorder]')) was(...a); }; }
const tg = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
  const m = q.url.split('/').pop(), body = JSON.parse(b || '{}'), ok = result => r.end(JSON.stringify({ ok: true, result })), bad = d => { r.statusCode = 500; r.end(JSON.stringify({ ok: false, error_code: 500, description: d })); };
  if (!q.url.startsWith(`/bot${TOKEN}/`)) return bad('wrong code');
  if (m === 'getMe') return ok({ id: 1, username: 'pretend_bot' });
  if (m === 'getChatAdministrators') return adminsDown ? bad('Internal') : ok(adminIds.map(id => ({ user: { id } })));
  if (m === 'sendMessage') { sent.push(body); return ok({}); }
  if (m === 'setWebhook') { if (refuse) return bad('no'); hook = body; return ok(true); }
  if (m === 'deleteWebhook') { hook = { url: '' }; return ok(true); }
  if (m === 'getWebhookInfo') return ok({ url: hook.url, pending_update_count: waiting, ...(waiting && { last_error_message: 'timeout', last_error_date: T }) });
  bad('unknown ' + m);
}); });
let base, uid = 100;
const deliver = async (o, secret = hook.secret_token) => (await fetch(base + '/telegram', { method: 'POST', headers: { 'content-type': 'application/json', ...(secret && { 'x-telegram-bot-api-secret-token': secret }) }, body: JSON.stringify({ update_id: ++uid, ...o }) })).status;
const call = async (path, body, key = keyFor(TOKEN, 'read')) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-recorder-key': key }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const sync = () => call('/sync?after=0'), GR = { id: -2002, title: 'Pretend group', type: 'supergroup' };
const post = (id, text, from = 77, more = {}) => ({ message: { message_id: id, date: T - 100 + id, chat: GR, from: { id: from, first_name: 'Private Person', username: 'secretname' }, text, ...more } });
const member = (status, chat = GR) => ({ my_chat_member: { chat, from: { id: 5 }, date: T, new_chat_member: { status } } });
let n = 0; const ok = m => { n++; console.log('  ok  ' + m); };
(async () => {
  await new Promise(r => tg.listen(0, '127.0.0.1', r)); const api = `http://127.0.0.1:${tg.address().port}`;
  const rec = createRecorder({ store, token: TOKEN, url: 'https://pretend.example/', api, quiet: 60, now: () => Date.now() + clock }), off = createRecorder({ store, token: '', api });
  const app = express(); app.use(express.json()); app.use('/r', rec.router); app.use('/off', off.router);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); base = `http://127.0.0.1:${srv.address().port}/r`;

  assert.strictEqual((await fetch(base.replace('/r', '/off') + '/sync')).status, 503); ok('without a bot code it stays off and the rest of the site is untouched');
  assert.strictEqual((await call('/switch', { on: true })).status, 200); assert.strictEqual(hook.url, 'https://pretend.example/api/recorder/telegram'); assert.strictEqual(hook.max_connections, 1); assert.strictEqual(hook.drop_pending_updates, false); assert(/^[\w-]{1,256}$/.test(hook.secret_token)); ok('switching on asks Telegram for posts one at a time and keeps the waiting ones');
  for (const s of [null, 'wrong', keyFor(TOKEN, 'read')]) assert.strictEqual(await deliver(post(1, 'x'), s), 401);
  for (const [p, b] of [['/sync'], ['/record', { id: '1' }], ['/import', {}], ['/switch', { on: false }]]) for (const k of ['', 'wrong', hook.secret_token]) assert.strictEqual((await call(p, b, k)).status, 401); ok('nobody else can send posts, read them or change anything');

  await deliver(member('administrator')); await deliver(post(1, 'XAUUSD BUY 2600 SL 2595 TP 2610')); assert.strictEqual((await sync()).posts.length, 0); assert.strictEqual((await call('/record', { id: '-9' })).status, 404); assert.strictEqual((await call('/record', { id: '__proto__', on: true })).status, 404); await call('/record', { id: '-2002', on: true }); ok('nothing is saved before Record is pressed');
  await deliver(post(10, 'XAUUSD SELL 2670 SL 2675 TP 2655')); await deliver(post(11, 'I think gold buy', 55)); await deliver(post(12, 'US30 BUY 44100 SL 44000 TP 44300', 1087968824, { sender_chat: GR })); await deliver(post(13, 'copy', 777000, { sender_chat: { id: -1 }, is_automatic_forward: true })); await deliver(post(14, undefined, 77, { photo: [{ file_unique_id: 'a' }, { file_unique_id: 'b' }], caption: 'EURUSD BUY 1.08 SL 1.07 TP 1.09', reply_to_message: { message_id: 10 } })); await deliver(post(15, undefined, 55, { new_chat_members: [{ id: 3 }] }));
  let d = await sync(); assert.deepStrictEqual(d.posts.map(p => p.id), [10, 12, 14]); assert.strictEqual(d.posts[2].file, 'b'); assert.strictEqual(d.posts[2].reply, 10); assert(!/think gold|secretname|Private Person/.test(JSON.stringify(d) + log)); assert.deepStrictEqual(d.chats['-2002'].missing, []); ok('admins’ posts are saved; members, joins and names are not, and none of them look like a missing post');

  const u = { ...post(16, 'GBPJPY SHORT 191.250 SL 191.750 TP 190.250'), update_id: 9000 }; down = true; assert.strictEqual(await deliver(u), 500); down = false; assert.strictEqual(await deliver(u), 200); assert.strictEqual(await deliver(u), 200); d = await sync(); assert.strictEqual(d.posts.filter(p => p.id === 16).length, 1); assert.strictEqual(d.posts.find(p => p.id === 16).t, T - 84); ok('storage fails: Telegram is told to send it again, and it is saved once with its real time');
  clock += 4000e3; adminsDown = true; assert.strictEqual(await deliver(post(17, 'XAUUSD BUY 1 SL')), 500); adminsDown = false; assert.strictEqual(await deliver(post(17, 'XAUUSD BUY 2650 SL 2645')), 200); assert((await sync()).posts.some(p => p.id === 17)); ok('cannot check who is an admin: asks for it again instead of losing it');
  await Promise.all([1, 2, 3].map(() => deliver(post(18, 'same post three times at once')))); assert.strictEqual((await sync()).posts.filter(p => p.id === 18).length, 1); ok('the same post three times at once is saved once');

  const ed = (id, text, e, from) => ({ edited_message: { ...post(id, text, from).message, edit_date: T + e } });
  await deliver(ed(10, 'XAUUSD SELL 2670 SL 2675 TP 2655', 1)); await deliver(ed(10, 'XAUUSD SELL 2670 SL 2690 TP 2655', 2)); await deliver(ed(11, 'member edit', 3, 55)); d = await sync(); const v = d.posts.filter(p => p.id === 10); assert.strictEqual(v.length, 2); assert.strictEqual(v[0].text, 'XAUUSD SELL 2670 SL 2675 TP 2655'); assert.strictEqual(v[1].k, 'edit'); assert(!JSON.stringify(d).includes('member edit')); ok('a real edit is kept beside the first version; a reaction is ignored');

  const say = (id, text) => ({ message: { message_id: 1, date: T, chat: { id, type: 'private' }, from: { id }, text } });
  await deliver(say(6, 'hello')); await deliver(say(6, '/start wrong')); await sleep(120); assert.strictEqual(sent.length, 0);
  const code = (await sync()).linkCode; await deliver(say(5, '/start ' + code)); await deliver(say(6, '/start ' + code)); await sleep(150); d = await sync(); assert.strictEqual(d.helpers, 1); assert.strictEqual(sent.length, 1); assert(!JSON.stringify(d.posts).includes('hello')); ok('linking works once, and strangers get no answer');

  await deliver(post(19, 'ok')); await deliver(post(25, 'XAUUSD BUY 2700 SL 2690 TP 2720')); await rec.watch(); assert.strictEqual(sent.length, 1); await deliver(post(21, 'late one')); d = await sync(); assert.deepStrictEqual(d.chats['-2002'].missing.map(g => [g.from, g.to]), [[20, 20], [22, 24]]); clock += 700e3; await rec.watch(); await rec.watch(); assert.strictEqual(sent.length, 2); assert(/20, 22 to 24/.test(sent[1].text)); ok('missing post numbers are reported on Telegram, once, after ten minutes for late ones to arrive');

  hook = { url: '' }; await rec.watch(); assert(hook.url.endsWith('/api/recorder/telegram')); assert(/reconnected/.test(sent.pop().text)); waiting = 3; await rec.watch(); const c0 = sent.length; await rec.watch(); await rec.watch(); assert.strictEqual(sent.length, c0 + 1); assert(/3 posts are waiting/.test(sent.pop().text)); waiting = 0; await rec.watch(); ok('if Telegram stops sending, it reconnects and says so; posts stuck waiting are reported once');
  await deliver(member('member')); assert(/no longer an admin/.test(sent.pop().text)); await deliver(member('kicked')); assert(/Recording has stopped/.test(sent.pop().text)); await deliver(member('administrator')); assert.strictEqual((await sync()).chats['-2002'].on, true); ok('removed from the group or no longer an admin: says so at once');

  const RI = { id: -4004, title: 'Rival', type: 'channel', username: 'rival' }, fw = (who, id, t, text, o = {}) => ({ message: { message_id: 2, date: T, chat: { id: who, type: 'private' }, from: { id: who }, text, forward_origin: { type: 'channel', date: t, chat: RI, message_id: id, ...o } } });
  await deliver(fw(6, 1, T, 'XAUUSD BUY 2650 SL 2645 TP 2660')); await deliver(fw(5, 500, T - 9000, 'XAUUSD BUY 2650 SL 2645 TP 2660')); await deliver(fw(5, 500, T - 9000, 'XAUUSD BUY 2650 SL 2645 TP 2660')); await deliver(fw(5, 500, T - 9000, 'XAUUSD BUY 2650 SL 2630 TP 2660')); await deliver(fw(5, 9, T, 'x 1.0711', { chat: { id: -5, title: 'Secret VIP', type: 'channel' } })); await sleep(200);
  const said = sent.pop().text; for (const w of ['Saved 1 signal', 'Forward sooner', 'Already had 1', '1 post has changed', 'private channel']) assert(said.includes(w), w + '\n' + said); d = await sync(); const riv = d.posts.filter(p => p.chat === -4004); assert.deepStrictEqual(riv.map(p => p.k), ['post', 'edit']); assert.strictEqual(riv[0].t, T - 9000); assert(!JSON.stringify(d).includes('1.0711')); ok('forwarding works as on the Mac, answered in one message');

  assert.strictEqual(await deliver({ message: { chat: null } }), 200); assert.strictEqual((await sync()).problems, 1); assert(/could not understand/.test(sent.pop().text)); assert.strictEqual(await deliver({ something_new: {} }), 200); ok('an unknown kind of message is reported and does not block the posts behind it');
  await deliver({ message: { message_id: 30, date: T, chat: GR, migrate_to_chat_id: -3003 } }); await deliver({ message: { ...post(2, 'EURUSD BUY 1.0800 SL 1.0780').message, chat: { ...GR, id: -3003 } } }); d = await sync(); assert.strictEqual(d.posts[d.posts.length - 1].chat, -2002); assert(!d.chats['-2002']); ok('a group that changes number keeps its history');

  const before = (await sync()).posts.length, old = { u: 5, k: 'post', chat: -2002, id: 7, t: T - 999, got: T - 990, text: 'saved on the Mac' }; assert.strictEqual((await call('/import', { chats: { '-3003': { title: 'must not replace' }, '-8': { title: 'New', on: true } }, helpers: [9], posts: [old, d.posts[0]] })).added, 1); assert.strictEqual((await call('/import', { posts: [old] })).added, 0); assert.strictEqual((await call('/import', { posts: [{ k: 'post', id: 1 }] })).status, 400); d = await sync(); assert.strictEqual(d.posts.length, before + 1); assert.strictEqual(d.chats['-3003'].title, GR.title); assert.strictEqual(d.helpers, 2); ok('copying from the Mac twice adds nothing twice and replaces nothing');
  const many = Array.from({ length: 45 }, (_, i) => ({ k: 'post', chat: -8, id: i + 1, t: T, text: 'p' + i })); for (let r = 0; r < 5; r++) await call('/import', { posts: many.map(p => ({ ...p, id: p.id + r * 45 })) });
  const got = new Set(); let after = 0, more = true, pages = 0; while (more && pages++ < 9) { const p = await call('/sync?after=' + after); p.posts.forEach(x => got.add(x.key)); after = p.posts[p.posts.length - 1].saved; more = p.more; } assert.strictEqual(got.size, before + 1 + 225); assert(pages > 1); ok('a long list comes across whole, in parts');

  await call('/switch', { on: false }); assert.strictEqual(hook.url, ''); assert.strictEqual((await sync()).connected, false); refuse = true; assert.strictEqual((await call('/switch', { on: true })).status, 500); assert.strictEqual((await sync()).connected, false); ok('it can be switched off again, and a failed switch-on leaves it off');
  assert(!log.includes('madeupcode')); const c = { last: 5, missing: [] }; markSeen(c, 9, 1); markSeen(c, 7, 1); markSeen(c, 7, 1); assert.deepStrictEqual(c.missing.map(g => [g.from, g.to]), [[6, 6], [8, 8]]); ok('the bot code is never printed');
  console.log(`always-on recorder (${real ? 'Firestore emulator' : fake ? 'stand-in for Firestore' : 'memory'}): all ${n} checks passed`); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
