// Tells the site's owner that a ticket is waiting, through the Telegram bot the recorder already uses.
//
//   a new ticket, or a member writes again    at once, then at most one message every five minutes
//   still not read                            a reminder once a day
//
// The message holds numbers only: no names and no words from the ticket.
// This server sleeps when nobody is using the site, so the page wakes it (POST /api/tickets/nudge) after every ticket.
// Nothing counts as "told" until Telegram has accepted the message, so a failed one is tried again.
const express = require('express');

const MIN = 60e3, GAP = 5 * MIN, NAG = 24 * 60 * MIN;
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
const KIND = { broken: n => many(n, 'person says something is broken', 'people say something is broken'), idea: n => many(n, 'person has an idea', 'people have an idea'), stuck: n => many(n, 'person needs help', 'people need help') };

function createTicketWatch({ db, tell, requireAuth, now = Date.now, site = 'https://thetraderhub.web.app', every = 5 * MIN, settle = 1500 }) {
  if (typeof tell !== 'function') throw new Error('ticketWatch needs a way to tell the owner');
  const say = m => console.log('[Ticket watch] ' + m);
  let running = null, again = false, timer = null;

  const words = (list, late) => (late ? 'Still waiting for you on The Trader Hub:\n' : 'The Trader Hub:\n')
    + Object.keys(KIND).map(k => [k, list.filter(x => x.kind === k).length]).filter(([, n]) => n).map(([k, n]) => '- ' + KIND[k](n) + '.').join('\n') + `\n\nRead and answer: ${site}/v2/index.html#help`;

  async function check() {
    const d = db(), ref = d.collection('ticketWatch').doc('state'), had = await ref.get(), s = { told: [], at: 0, ...(had.exists ? had.data() : {}) }, t = now();
    const open = (await d.collection('tickets').where('state', '==', 'new').limit(200).get()).docs.map(x => ({ key: x.id + '_' + (x.data().talk || []).length, kind: x.data().kind }));
    const told = new Set(s.told), fresh = open.some(x => !told.has(x.key)) && t - s.at >= GAP, late = open.length > 0 && t - s.at >= NAG;
    if (fresh || late) {
      if (!await tell(words(open, !open.some(x => !told.has(x.key))))) { say('Telegram did not take the message. I will try again.'); return false; }
      await ref.set({ told: open.map(x => x.key), at: t }); return true;
    }
    const still = s.told.filter(k => open.some(x => x.key === k)); if (still.length !== s.told.length) await ref.set({ ...s, told: still });
    return false;
  }
  /* One look at a time. Asked again while looking: look once more afterwards. */
  function look() {
    if (running) { again = true; return running; }
    running = check().catch(e => { say('Could not look: ' + e.message); return false; }).then(async r => { running = null; if (again) { again = false; return (await look()) || r; } return r; });
    return running;
  }
  const soon = () => { if (!timer) { timer = setTimeout(() => { timer = null; look(); }, settle); timer.unref(); } };

  const router = express.Router();
  router.post('/nudge', requireAuth, (req, res) => { soon(); res.status(202).json({ ok: true }); });
  return { router, look, start() { soon(); setInterval(look, every).unref(); } };
}

module.exports = { createTicketWatch };
