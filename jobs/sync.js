const cron = require('node-cron');
const store = require('../utils/store');
const cryptoUtils = require('../utils/crypto');
const aggregator = require('../services/aggregator');
const normalizer = require('../middleware/normalizer');

/**
 * Initializes and schedules the background syncing cron job.
 */
function startSyncJob() {
  // Cron syntax: Run every 2 minutes to make it easily observable during testing
  cron.schedule('*/2 * * * *', async () => {
    console.log(`[Background Sync] Triggering scheduled execution at ${new Date().toISOString()}`);
    await performSync();
  });
  console.log('[Background Sync] Cron scheduler registered (runs every 2 minutes).');
}

/**
 * Iterates over linked brokers, decrypts keys, fetches execution logs, and normalizes them.
 *
 * @param {string|null} uid  Sync only this user's accounts. Omit for the scheduled
 *                           run, which sweeps every user. HTTP routes always pass
 *                           a uid so one caller can never trigger work on another
 *                           user's credentials.
 */
async function performSync(uid = null) {
  let connections;
  try {
    connections = uid ? await store.listConnections(uid) : await store.listAllConnections();
  } catch (err) {
    console.error('[Background Sync] Could not read connections:', err.message);
    return;
  }

  if (connections.length === 0) {
    console.log(`[Background Sync] No connected broker accounts found${uid ? ` for user ${uid}` : ''}. Sync skipped.`);
    return;
  }

  for (const conn of connections) {
    try {
      console.log(`[Background Sync] Retrieving history for ${conn.brokerName} (ID: ${conn.accountId}, user: ${conn.uid})...`);

      // Decrypt credentials securely on-the-fly
      const decryptedKey = cryptoUtils.decryptToken(conn.encryptedToken);

      // Fetch raw telemetry logs
      const rawTrades = await aggregator.fetchBrokerTrades(conn.brokerName, decryptedKey);

      let newTradesAdded = 0;

      // Normalize and cache against the owning user, never the caller
      for (const raw of rawTrades) {
        const normalized = normalizer.normalizeTrade(raw, conn.brokerName);
        if (normalized) {
          const added = await store.addTradeIfNew(conn.uid, normalized);
          if (added) newTradesAdded++;
        }
      }

      console.log(`[Background Sync] Completed ${conn.brokerName} sync. Added ${newTradesAdded} new verified trades.`);
    } catch (err) {
      console.error(`[Background Sync] Error executing sync for ${conn.brokerName}:`, err.message);
    }
  }
}

module.exports = {
  startSyncJob,
  performSync
};
