// Firebase Admin initialisation — single shared instance for Firestore and Auth.
//
// Credentials come from FIREBASE_SERVICE_ACCOUNT_B64: the base64 of the service
// account JSON. Base64 rather than the raw JSON because the private key contains
// newlines, which .env files and Render's environment editor both mangle.
//
// Uses the modular API (firebase-admin/app, /firestore, /auth). firebase-admin v13+
// removed the old `admin.credential.cert` namespace style found in most tutorials.

const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth: getAdminAuth } = require('firebase-admin/auth');

let app = null;
let db = null;
let initError = null;

function init() {
  const encoded = process.env.FIREBASE_SERVICE_ACCOUNT_B64;

  if (!encoded) {
    initError = 'FIREBASE_SERVICE_ACCOUNT_B64 is not set';
    console.error(`[Firebase] Not initialised: ${initError}. Broker routes will reject all requests.`);
    return;
  }

  try {
    const serviceAccount = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    // Guard against double-init when this module is required from several places.
    app = getApps().length ? getApps()[0] : initializeApp({ credential: cert(serviceAccount) });
    db = getFirestore(app);
    // Normalised trades can carry undefined fields when a broker omits a value.
    // Without this, a single undefined property rejects the whole write.
    db.settings({ ignoreUndefinedProperties: true });
    console.log(`[Firebase] Initialised for project "${serviceAccount.project_id}".`);
  } catch (err) {
    initError = err.message;
    console.error(`[Firebase] Failed to initialise: ${err.message}. Broker routes will reject all requests.`);
  }
}

init();

/** True when Firestore and Auth are usable. Callers must fail closed when false. */
function isReady() {
  return app !== null;
}

/** Why initialisation failed, for surfacing in health checks. Null when healthy. */
function getInitError() {
  return initError;
}

function getDb() {
  if (!db) throw new Error(`Firestore unavailable: ${initError}`);
  return db;
}

function getAuth() {
  if (!app) throw new Error(`Firebase Auth unavailable: ${initError}`);
  return getAdminAuth(app);
}

module.exports = { isReady, getInitError, getDb, getAuth };
