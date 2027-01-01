// Group recorder, always on. Telegram sends each new post here; it is stored before Telegram is told "got it".
// If anything fails we answer with an error on purpose, and Telegram sends the same post again.
//
// What is kept: posts by admins of groups that Record was pressed for, and posts from public channels forwarded by a linked helper.
// Members' messages are never kept, only the fact that a message number was used, so that a missing number can be noticed.
// The only secret is the bot code (TELEGRAM_BOT_TOKEN). The two keys below are worked out from it, so nothing else needs setting up.
const crypto = require('crypto');
const express = require('express');
const { read } = require('../utils/signalReader');

const MEDIA = ['photo', 'video', 'document', 'animation', 'voice', 'audio', 'sticker', 'poll'];
const UPDATES = ['channel_post', 'edited_channel_post', 'message', 'edited_message', 'my_chat_member'];
const keyFor = (token, use) => crypto.createHmac('sha256', token).update('tth-recorder-' + use).digest('hex');
const sameKey = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const stamp = e => (e.text || '') + '|' + (e.file || '');
const eventKey = e => `${e.chat}_${e.id}_${e.k === 'edit' ? `e_${e.e}_${crypto.createHash('sha256').update(stamp(e)).digest('hex').slice(0, 12)}` : 'p'}`;

/* ---------- post numbers ---------- */
/* Telegram numbers every message in a group in order. A number we were never sent is written down. */
function markSeen(c, id, t) {
  c.missing = c.missing || [];
  if (c.last == null) { c.last = id; return; }
  if (id > c.last) { if (id > c.last + 1) c.missing.push({ from: c.last + 1, to: id - 1, t, told: false }); c.last = id; }
  else c.missing = c.missing.flatMap(g => id < g.from || id > g.to ? [g] : [{ ...g, to: id - 1 }, { ...g, from: id + 1 }].filter(x => x.from <= x.to));   // it came late
  if (c.missing.length > 300) c.missing = c.missing.slice(-300);
}

/* ---------- reading one update ---------- */
function content(m) {
  const media = MEDIA.find(k => m[k]), text = m.text || m.caption || '', file = m.photo ? m.photo[m.photo.length - 1].file_unique_id : media && m[media].file_unique_id;
  return { text, ...(media && { media }), ...(file && { file }) };
}
/* No waiting and no storage in here, so an error can only mean the update has a shape we do not know. */
function parse(u) {
  const j = u.my_chat_member;
  if (j) return j.chat.type === 'private' ? null : { type: 'member', id: j.chat.id, title: String(j.chat.title || 'Untitled').slice(0, 120), kind: j.chat.type, there: ['administrator', 'member', 'creator'].includes(j.new_chat_member.status), admin: j.new_chat_member.status === 'administrator' };
  const m = u.channel_post || u.edited_channel_post || u.message || u.edited_message;
  if (!m) return null;
  if (m.chat.type === 'private') return u.message ? { type: 'helper', who: m.from.id, said: m.text || '', from: m.forward_origin || null, body: content(m) } : null;
  if (m.migrate_to_chat_id) return { type: 'move', id: m.chat.id, to: m.migrate_to_chat_id };
  const edit = !!(u.edited_channel_post || u.edited_message), body = content(m), self = m.chat.type === 'channel' || !!(m.sender_chat && m.sender_chat.id === m.chat.id);
  const ours = !m.is_automatic_forward && (body.text || body.media) && (self || (m.from && !m.sender_chat));
  return { type: 'post', id: m.chat.id, msg: m.message_id, edit, asks: self ? null : m.from && m.from.id,
    event: ours ? { u: u.update_id, k: edit ? 'edit' : 'post', id: m.message_id, t: m.date, ...(edit && { e: m.edit_date || m.date }), ...body, ...(m.reply_to_message && { reply: m.reply_to_message.message_id }), ...(m.forward_origin && { fwd: true }) } : null };
}

function createRecorder({ store, token = process.env.TELEGRAM_BOT_TOKEN, url = process.env.RENDER_EXTERNAL_URL, api = 'https://api.telegram.org', now = Date.now, quiet = 3000, grace = 600 }) {
  const HOOK = token && keyFor(token, 'webhook'), READ = token && keyFor(token, 'read'), sec = () => Math.floor(now() / 1000);
  const say = m => console.log('[Recorder] ' + String(m).split(token || '\0').join('***'));

  async function call(method, body = {}) {
    const r = await fetch(`${api}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw Object.assign(new Error(j.description || 'HTTP ' + r.status), { code: j.error_code || r.status });
    return j.result;
  }
  const admins = new Map();
  async function isAdmin(chat, user) {
    let a = admins.get(chat);
    if (!a || sec() - a.t > 3600 || (!a.ids.has(user) && sec() - a.t > 60)) {            // someone just made an admin counts within a minute
      a = { t: sec(), ids: new Set((await call('getChatAdministrators', { chat_id: chat })).map(m => m.user.id)) };      // no answer = error = Telegram sends the post again
      admins.set(chat, a);
    }
    return a.ids.has(user);
  }
  async function tell(state, text) { let ok = false; for (const h of state.helpers) await call('sendMessage', { chat_id: h, text }).then(() => { ok = true; }, e => say('Could not send an alert: ' + e.message)); return ok; }

  /* ---------- one short answer for a whole batch of forwards ---------- */
  const outbox = new Map();
  function note(to, kind, why) {
    const o = outbox.get(to) || { list: [] }; o.list.push({ kind, why }); outbox.set(to, o);
    clearTimeout(o.timer); o.timer = setTimeout(() => { outbox.delete(to); answer(to, o.list); }, quiet);
  }
  function answer(to, list) {
    const n = k => list.filter(x => x.kind === k).length, many = (c, one, more) => `${c} ${c === 1 ? one : more}`, whys = k => [...new Set(list.filter(x => x.kind === k).map(x => x.why))].slice(0, 4), out = whys('say');
    if (n('signal')) out.push(`Saved ${many(n('signal'), 'signal', 'signals')}.`);
    if (n('late')) out.push(`${n('late')} of them ${n('late') === 1 ? 'was' : 'were'} posted over 15 minutes before you sent it. Forward sooner if you can: I cannot see edits made before then.`);
    if (n('check')) out.push(`${many(n('check'), 'post needs', 'posts need')} checking:\n` + whys('check').map(w => '- ' + w).join('\n'));
    if (n('changed')) out.push(`${many(n('changed'), 'post has', 'posts have')} changed since you first sent it. The first version still counts.`);
    if (n('other')) out.push(`Saved ${many(n('other'), 'other post', 'other posts')} (no new signal in ${n('other') === 1 ? 'it' : 'them'}).`);
    if (n('again')) out.push(`Already had ${n('again')}.`);
    if (n('no')) out.push(`Not saved:\n` + whys('no').map(w => '- ' + w).join('\n'));
    if (out.length) call('sendMessage', { chat_id: to, text: out.join('\n\n') }).catch(e => say('Could not answer: ' + e.message));      // the posts are saved either way
  }

  /* ---------- handling one update ---------- */
  const pack = (chat, e) => { const x = { ...e, chat, got: e.got || sec(), saved: now() }; return { ...x, msg: chat + ':' + x.id, key: eventKey(x) }; };
  const heard = s => { s.lastContact = sec(); return s; };

  async function handle(p) {
    const st = await store.state();
    if (p.type === 'member') {
      const had = st.chats[p.id];
      if (!had && (!p.there || Object.keys(st.chats).length >= 150)) return;
      admins.delete(p.id);
      const { state } = await store.commit(null, s => { s.chats[p.id] = { on: false, since: null, ...s.chats[p.id], title: p.title, type: p.kind, there: p.there, admin: p.admin }; return heard(s); });
      if (had && had.on && !p.there) await tell(state, `Recording has stopped in ${p.title}: I was removed from the group. Add me back as an admin.`);
      else if (had && had.on && had.admin && !p.admin && p.kind !== 'channel') await tell(state, `I am no longer an admin in ${p.title}, so I may not see posts. Please make me an admin again.`);
      return;
    }
    if (p.type === 'move') {                                   // Telegram gave the group a new number: keep its history together
      if (st.chats[p.id]) await store.commit(null, s => { const old = s.chats[p.id]; if (old) { s.chats[p.to] = { ...old, as: old.as || p.id, type: 'supergroup', last: null, missing: [] }; delete s.chats[p.id]; } return heard(s); });
      return;
    }
    if (p.type === 'helper') return fromHelper(p, st);
    const chat = st.chats[p.id];
    if (!chat || !chat.on) return;
    let event = p.event && (p.asks == null || await isAdmin(p.id, p.asks)) ? pack(chat.as || p.id, p.event) : null;
    if (event && p.edit) { const before = await store.latest(event.msg); if (before && stamp(before) === stamp(event)) event = null; }      // a reaction, not a real edit
    if (p.edit && !event) return;
    await store.commit(event, s => { const c = s.chats[p.id]; if (c && !p.edit) markSeen(c, p.msg, sec()); return heard(s); });
  }

  async function fromHelper(p, st) {
    const who = p.who;
    if (st.linkCode && sameKey(p.said, '/start ' + st.linkCode)) {
      await store.commit(null, s => { if (!s.helpers.includes(who)) s.helpers.push(who); s.linkCode = crypto.randomBytes(12).toString('hex'); return heard(s); });
      return note(who, 'say', 'Linked. I will message you here if a post goes missing or recording stops. You can also forward me signals from public channels.');
    }
    if (!st.helpers.includes(who)) return;                     // strangers get no answer and nothing is kept
    const f = p.from;
    if (!f) return note(who, 'say', 'Forward me a post from a public channel. I cannot use messages you type.');
    if (f.type !== 'channel') return note(who, 'no', 'It was not posted by a channel, so I cannot tell which group it is from.');
    if (!f.chat.username) return note(who, 'no', `${f.chat.title} is a private channel. I only keep public ones.`);
    const id = f.chat.id, had = st.chats[id];
    if (had && !had.forwarded) return note(who, 'no', `${f.chat.title} already has the bot in it.`);
    if (had && !had.on) return note(who, 'no', `You stopped recording ${f.chat.title}.`);
    if (!had && Object.values(st.chats).filter(c => c.forwarded).length >= 100) return note(who, 'no', 'That is 100 channels, which is the limit.');
    let event = pack(id, { k: 'post', id: f.message_id, t: f.date, via: 'forward', ...p.body });
    const before = await store.latest(event.msg);
    if (before && stamp(before) === stamp(event)) return note(who, 'again');
    if (before) event = pack(id, { ...event, k: 'edit', e: sec() });                    // sent twice and the words differ: the channel edited it
    await store.commit(event, s => { if (!s.chats[id]) s.chats[id] = { title: String(f.chat.title || f.chat.username).slice(0, 120), type: 'channel', username: f.chat.username, forwarded: true, on: true, since: sec(), there: true }; return heard(s); });
    if (before) return note(who, 'changed');
    const r = read(event.text);
    note(who, r.kind === 'signal' ? 'signal' : r.kind === 'check' || r.kind === 'update' ? 'check' : 'other', r.kind === 'check' ? r.why : r.kind === 'update' ? 'It is about a trade, but I cannot tell which one.' : '');
    if (r.kind === 'signal' && event.got - event.t > 900) note(who, 'late');
  }

  /* ---------- the watchman ---------- */
  let hook = null, stuck = 0;
  async function watch() {
    if (!token) return;
    let st = await store.state();
    if (st.hook) {
      hook = await call('getWebhookInfo');
      if (hook.url !== st.hook) { await connect(st.hook); await tell(st, 'Telegram had stopped sending me posts. I have reconnected. I will tell you if any post numbers are missing.'); }
      if (hook.pending_update_count > 0) { if (++stuck === 2) await tell(st, `${hook.pending_update_count} posts are waiting and have not been saved yet. Telegram keeps trying. Last problem: ${hook.last_error_message || 'none given'}.`); } else stuck = 0;
    }
    const due = g => !g.told && sec() - g.t >= grace, lines = [];
    for (const c of Object.values(st.chats)) { const g = (c.missing || []).filter(due); if (g.length) lines.push(`${c.title}: ` + g.slice(0, 10).map(x => x.from === x.to ? x.from : `${x.from} to ${x.to}`).join(', ') + (g.length > 10 ? ' and more' : '')); }
    if (lines.length && await tell(st, `I was never sent these post numbers, so please check them:\n${lines.join('\n')}\n\nA post by another bot, or one deleted at once, can also cause this.`))
      await store.commit(null, s => { for (const c of Object.values(s.chats)) for (const g of c.missing || []) if (due(g)) g.told = true; return s; });
  }
  const connect = address => call('setWebhook', { url: address, secret_token: HOOK, max_connections: 1, allowed_updates: UPDATES, drop_pending_updates: false });      // one at a time, so posts arrive in order

  /* ---------- the web addresses ---------- */
  const router = express.Router(), safe = f => async (req, res) => { try { await f(req, res); } catch (e) { say(e.message); if (!res.headersSent) res.status(500).json({ error: 'Not done. Try again.' }); } };
  router.use((req, res, next) => token ? next() : res.status(503).json({ error: 'The recorder has no bot code yet.' }));

  router.post('/telegram', async (req, res) => {
    if (!sameKey(req.get('x-telegram-bot-api-secret-token'), HOOK)) return res.status(401).json({ error: 'No' });
    let p = null;
    try { p = parse(req.body || {}); }
    catch (e) {                                                // sending it again would not help, and it must not hold up the posts behind it
      say('An update could not be understood: ' + e.message);
      try { const { state } = await store.commit(null, s => { s.problems++; return s; }); await tell(state, 'Telegram sent me something I could not understand, so it was not saved. Please check your latest post on the recorder page.'); return res.json({ ok: true }); }
      catch { return res.status(500).json({ error: 'Send it again' }); }
    }
    try { if (p) await handle(p); res.json({ ok: true }); }
    catch (e) { say('Not saved, Telegram will send it again: ' + e.message); res.status(500).json({ error: 'Send it again' }); }
  });

  const owner = (req, res, next) => sameKey(req.get('x-recorder-key'), READ) ? next() : res.status(401).json({ error: 'No' });

  /* Everything new since the last visit, for the private page on the owner's Mac. */
  router.get('/sync', owner, safe(async (req, res) => {
    let s = await store.state();
    if (!s.linkCode || !s.bot) { const me = s.bot || await call('getMe'); s = (await store.commit(null, x => { x.linkCode = x.linkCode || crypto.randomBytes(12).toString('hex'); x.bot = { id: me.id, username: me.username }; return x; })).state; }
    if (s.hook) hook = await call('getWebhookInfo').catch(() => null);
    const posts = await store.since(Math.max(0, +req.query.after || 0), 200);
    res.set('cache-control', 'no-store').json({ chats: s.chats, helpers: s.helpers.length, linkCode: s.linkCode, bot: s.bot, lastContact: s.lastContact, problems: s.problems, connected: !!s.hook,
      telegram: s.hook ? hook ? { ok: hook.url === s.hook, waiting: hook.pending_update_count, error: hook.last_error_message || null, errorAt: hook.last_error_date || null } : { ok: false, waiting: 0, error: 'Telegram did not answer' } : null, posts, more: posts.length === 200 });
  }));

  router.post('/record', owner, safe(async (req, res) => {
    const { id, on } = req.body || {}; let found = false;
    await store.commit(null, s => { const c = Object.hasOwn(s.chats, String(id)) && s.chats[id]; if (c) { found = true; if (c.on !== (on === true)) { c.last = null; } c.on = on === true; if (c.on && !c.since) c.since = sec(); } return s; });
    res.status(found ? 200 : 404).json({ ok: found });
  }));

  /* Bring over what the Mac has already saved. Running it twice changes nothing. */
  router.post('/import', owner, safe(async (req, res) => {
    const { chats = {}, helpers = [], posts = [] } = req.body || {};
    if (!Array.isArray(posts) || posts.length > 50 || !Array.isArray(helpers) || posts.some(e => !['post', 'edit'].includes(e.k) || ![e.chat, e.id, e.t].every(Number.isInteger) || (e.k === 'edit' && !Number.isInteger(e.e)))) return res.status(400).json({ error: 'Not in the right form' });
    await store.commit(null, s => {
      for (const [id, c] of Object.entries(chats)) if (/^-\d+$/.test(id) && !s.chats[id]) s.chats[id] = c;
      s.helpers = [...new Set([...s.helpers, ...helpers.filter(Number.isInteger)])]; return s;
    });
    let added = 0;
    for (const e of posts) if ((await store.commit(pack(e.chat, e), s => s)).isNew) added++;
    res.json({ added, had: posts.length - added });
  }));

  /* The switch: on = Telegram sends posts here. off = it stops, and the Mac can collect them again. Posts waiting at Telegram are kept both ways. */
  router.post('/switch', owner, safe(async (req, res) => {
    if (req.body && req.body.on === true) {
      if (!/^https:\/\//.test(url || '')) return res.status(503).json({ error: 'This server does not know its own address.' });
      const address = url.replace(/\/$/, '') + '/api/recorder/telegram';
      await store.commit(null, s => { s.hook = address; return s; });
      try { await connect(address); } catch (e) { await store.commit(null, s => { s.hook = null; return s; }); throw e; }
    } else { await call('deleteWebhook', { drop_pending_updates: false }); await store.commit(null, s => { s.hook = null; return s; }); }
    res.json({ ok: true });
  }));

  /* For other parts of the site that need to reach the owner. True once Telegram has taken it. */
  const alert = async text => (token ? tell(await store.state(), text) : false);
  return { router, watch, alert, start() { if (token) setInterval(() => watch().catch(e => say('Check failed: ' + e.message)), 300000).unref(); say(token ? 'Ready.' : 'No TELEGRAM_BOT_TOKEN set, so it is off.'); } };
}

module.exports = { createRecorder, keyFor, markSeen };
