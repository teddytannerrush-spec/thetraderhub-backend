// Persistence for broker linkages and the synced trade cache.
//
// Previously two in-memory arrays on a single module object. That had two faults:
// everything was lost on every restart or redeploy, and nothing recorded *whose*
// data it was — connections were keyed by broker name alone, so a second user
// linking the same broker overwrote the first, and every user saw every trade.
//
// Now Firestore, with a uid on every record. Document IDs are derived from the
// uid, so a user can only ever address their own rows.
//
// Every function is async — callers must await.

const { getDb } = require('./firebase');

const CONNECTIONS = 'brokerConnections';
const TRADES = 'trades';

/** Deterministic doc id, so connecting the same broker twice updates rather than duplicates. */
function connectionId(uid, brokerName) {
  return `${uid}__${brokerName.toLowerCase()}`;
}

/** Deterministic doc id, which is what makes trade de-duplication a write rather than a query. */
function tradeId(uid, id) {
  return `${uid}__${id}`;
}

// --- BROKER CONNECTIONS ---

/** Every broker this user has linked. */
async function listConnections(uid) {
  const snap = await getDb().collection(CONNECTIONS).where('uid', '==', uid).get();
  return snap.docs.map(d => d.data());
}

/**
 * Every connection across all users — for the background cron job, which is not
 * acting on behalf of any one caller. Never expose this through an HTTP route.
 */
async function listAllConnections() {
  const snap = await getDb().collection(CONNECTIONS).get();
  return snap.docs.map(d => d.data());
}

/** Creates or replaces this user's connection for a broker. */
async function upsertConnection(uid, connection) {
  const record = {
    ...connection,
    uid,
    brokerLower: connection.brokerName.toLowerCase()
  };
  await getDb().collection(CONNECTIONS).doc(connectionId(uid, connection.brokerName)).set(record);
  return record;
}

/** Removes this user's connection for a broker. Returns true if one existed. */
async function removeConnection(uid, brokerName) {
  const ref = getDb().collection(CONNECTIONS).doc(connectionId(uid, brokerName));
  const doc = await ref.get();
  if (!doc.exists) return false;
  await ref.delete();
  return true;
}

// --- SYNCED TRADES ---

/** Every synced trade belonging to this user, newest first. */
async function listTrades(uid) {
  // Sorted in memory rather than with orderBy: combining a filter and a sort in
  // Firestore needs a composite index, and these result sets are small.
  const snap = await getDb().collection(TRADES).where('uid', '==', uid).get();
  return snap.docs
    .map(d => d.data())
    .sort((a, b) => String(b.syncedAt || '').localeCompare(String(a.syncedAt || '')));
}

/**
 * Stores a trade unless this user already has one with the same id.
 * Returns true when it was newly added.
 */
async function addTradeIfNew(uid, trade) {
  const ref = getDb().collection(TRADES).doc(tradeId(uid, trade.id));
  const existing = await ref.get();
  if (existing.exists) return false;

  await ref.set({
    ...trade,
    uid,
    brokerLower: String(trade.broker || '').toLowerCase(),
    syncedAt: new Date().toISOString()
  });
  return true;
}

/** Deletes this user's trades for one broker. Returns how many went. */
async function removeTradesForBroker(uid, brokerName) {
  const snap = await getDb()
    .collection(TRADES)
    .where('uid', '==', uid)
    .where('brokerLower', '==', brokerName.toLowerCase())
    .get();

  if (snap.empty) return 0;

  // Firestore caps a batch at 500 writes.
  const db = getDb();
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 450) {
    const batch = db.batch();
    docs.slice(i, i + 450).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
  return docs.length;
}

module.exports = {
  listConnections,
  listAllConnections,
  upsertConnection,
  removeConnection,
  listTrades,
  addTradeIfNew,
  removeTradesForBroker
};
