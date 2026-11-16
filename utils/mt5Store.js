// Storage for MT5 linking: link keys, linked accounts and the deals they send.
//
// Two implementations behind one interface:
//   firestore()  production. Every record carries the owner's uid, and every
//                document id starts with it, so one user can never address another's.
//   memory()     identical behaviour in plain objects, for tests.
//
// Link keys are stored only as a SHA-256 hash. A database leak therefore exposes no
// working keys. The plain key is shown to the user once and never kept.
//
// Collections:
//   mt5Keys/{keyHash}                    { uid, createdAt }
//   mt5Users/{uid}                       { keyHash, keyHint, keyCreatedAt }
//   mt5Accounts/{uid}__{login}__{server} account snapshot + running totals
//   mt5Deals/{accountId}__{ticket}       one MT5 deal

const KEYS = 'mt5Keys';
const USERS = 'mt5Users';
const ACCOUNTS = 'mt5Accounts';
const DEALS = 'mt5Deals';
const DEAL_TYPE_CREDIT = 3;   // credit is broker money lent for margin; it never touches the balance

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'unknown';
const accountId = (uid, a) => `${uid}__${a.login}__${slug(a.server)}`;
const dealId = (accId, ticket) => `${accId}__${ticket}`;
/** What a deal did to the account balance. */
const amountOf = d => (d.type === DEAL_TYPE_CREDIT ? 0 : d.profit + d.commission + d.swap + d.fee);
const round2 = n => Math.round(n * 100) / 100;

/** Apply one batch of deals to an account record. Pure, so both stores share it. */
function applyBatch(prev, uid, account, fresh, now) {
  const base = prev || { uid, login: account.login, server: account.server, firstSeen: now, dealCount: 0, sumAmounts: 0, firstDealTime: null, lastDealTime: null };
  let sum = base.sumAmounts, first = base.firstDealTime, last = base.lastDealTime;
  for (const d of fresh) {
    sum += amountOf(d);
    if (first == null || d.time < first) first = d.time;
    if (last == null || d.time > last) last = d.time;
  }
  return {
    ...base,
    company: account.company, currency: account.currency, mode: account.mode, leverage: account.leverage,
    reportedBalance: account.balance, reportedEquity: account.equity, eaVersion: account.eaVersion,
    lastSeen: now, dealCount: base.dealCount + fresh.length, sumAmounts: round2(sum), firstDealTime: first, lastDealTime: last,
  };
}

function firestore() {
  const { getDb } = require('./firebase');
  // getDb() throws when Firebase is not configured. Tag that as 503 so callers (and the
  // add-on, which retries later) can tell "server not ready" apart from a real fault.
  const db = () => {
    let d = null;
    try { d = getDb(); } catch (e) { throw Object.assign(new Error(e.message), { status: 503 }); }
    if (!d) throw Object.assign(new Error('Firestore unavailable'), { status: 503 });
    return d;
  };

  return {
    async createKey(uid, keyHash, keyHint, now) {
      const d = db();
      await d.runTransaction(async tx => {
        const userRef = d.collection(USERS).doc(uid);
        const user = await tx.get(userRef);
        if (user.exists && user.data().keyHash) tx.delete(d.collection(KEYS).doc(user.data().keyHash));   // the old key stops working
        tx.set(d.collection(KEYS).doc(keyHash), { uid, createdAt: now });
        tx.set(userRef, { keyHash, keyHint, keyCreatedAt: now });
      });
    },
    async revokeKey(uid) {
      const d = db(), userRef = d.collection(USERS).doc(uid);
      await d.runTransaction(async tx => {
        const user = await tx.get(userRef);
        if (user.exists && user.data().keyHash) tx.delete(d.collection(KEYS).doc(user.data().keyHash));
        tx.delete(userRef);
      });
    },
    async uidForKey(keyHash) {
      const snap = await db().collection(KEYS).doc(keyHash).get();
      return snap.exists ? snap.data().uid : null;
    },
    async keyInfo(uid) {
      const snap = await db().collection(USERS).doc(uid).get();
      return snap.exists ? { hint: snap.data().keyHint, createdAt: snap.data().keyCreatedAt } : null;
    },
    /** Store new deals and refresh the account, atomically. Re-sent deals are ignored, so sending twice is harmless. */
    async ingest(uid, account, deals, now) {
      const d = db(), accId = accountId(uid, account);
      const accRef = d.collection(ACCOUNTS).doc(accId);
      return d.runTransaction(async tx => {
        const refs = deals.map(x => d.collection(DEALS).doc(dealId(accId, x.ticket)));
        const [accSnap, ...snaps] = await tx.getAll(accRef, ...refs);
        const fresh = deals.filter((_, i) => !snaps[i].exists);
        const next = applyBatch(accSnap.exists ? accSnap.data() : null, uid, account, fresh, now);
        deals.forEach((x, i) => { if (!snaps[i].exists) tx.set(refs[i], { ...x, uid, accountId: accId, login: account.login, receivedAt: now }); });
        tx.set(accRef, next);
        return { added: fresh.length, duplicates: deals.length - fresh.length, account: { id: accId, ...next } };
      });
    },
    async listAccounts(uid) {
      const snap = await db().collection(ACCOUNTS).where('uid', '==', uid).get();
      return snap.docs.map(s => ({ id: s.id, ...s.data() }));
    },
    async listDeals(uid) {
      const snap = await db().collection(DEALS).where('uid', '==', uid).get();
      return snap.docs.map(s => s.data());
    },
    /** Remove every account and deal this user linked. Batches of 400 stay under Firestore's 500-write limit. */
    async deleteAll(uid) {
      const d = db();
      for (const col of [DEALS, ACCOUNTS]) {
        for (;;) {
          const snap = await d.collection(col).where('uid', '==', uid).limit(400).get();
          if (snap.empty) break;
          const b = d.batch();
          snap.docs.forEach(s => b.delete(s.ref));
          await b.commit();
        }
      }
    },
  };
}

function memory() {
  const keys = new Map(), users = new Map(), accounts = new Map(), deals = new Map();
  return {
    async createKey(uid, keyHash, keyHint, now) {
      const u = users.get(uid);
      if (u) keys.delete(u.keyHash);
      keys.set(keyHash, { uid, createdAt: now });
      users.set(uid, { keyHash, keyHint, keyCreatedAt: now });
    },
    async revokeKey(uid) { const u = users.get(uid); if (u) keys.delete(u.keyHash); users.delete(uid); },
    async uidForKey(keyHash) { return keys.has(keyHash) ? keys.get(keyHash).uid : null; },
    async keyInfo(uid) { const u = users.get(uid); return u ? { hint: u.keyHint, createdAt: u.keyCreatedAt } : null; },
    async ingest(uid, account, list, now) {
      const accId = accountId(uid, account);
      const fresh = list.filter(x => !deals.has(dealId(accId, x.ticket)));
      const next = applyBatch(accounts.get(accId) || null, uid, account, fresh, now);
      fresh.forEach(x => deals.set(dealId(accId, x.ticket), { ...x, uid, accountId: accId, login: account.login, receivedAt: now }));
      accounts.set(accId, next);
      return { added: fresh.length, duplicates: list.length - fresh.length, account: { id: accId, ...next } };
    },
    async listAccounts(uid) { return [...accounts].filter(([, a]) => a.uid === uid).map(([id, a]) => ({ id, ...a })); },
    async listDeals(uid) { return [...deals.values()].filter(x => x.uid === uid); },
    async deleteAll(uid) {
      for (const [k, v] of deals) if (v.uid === uid) deals.delete(k);
      for (const [k, v] of accounts) if (v.uid === uid) accounts.delete(k);
    },
  };
}

module.exports = { firestore, memory, amountOf, DEAL_TYPE_CREDIT };
