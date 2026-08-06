// Verifies the caller's Firebase ID token and attaches their uid to the request.
//
// The frontend already signs users in with Firebase Auth; this is the backend
// half of that. Without it the broker routes have no idea who is calling, which
// is why connections used to be keyed by broker name alone and were therefore
// shared across every user of the site.
//
// Fails closed: if Firebase is misconfigured, requests are rejected rather than
// waved through. A broken broker tab is recoverable; leaking one user's data to
// another is not.

const firebase = require('../utils/firebase');

async function requireAuth(req, res, next) {
  if (!firebase.isReady()) {
    console.error('[Auth] Rejecting request — Firebase unavailable:', firebase.getInitError());
    return res.status(503).json({
      error: 'Authentication is unavailable. The server is missing its Firebase credentials.'
    });
  }

  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      error: 'Missing Authorization header. Sign in and retry.'
    });
  }

  try {
    const decoded = await firebase.getAuth().verifyIdToken(match[1]);
    req.uid = decoded.uid;
    req.userEmail = decoded.email || null;
    return next();
  } catch (err) {
    // Expired tokens are routine — the frontend refreshes and retries — so this
    // is a warning, not an error.
    console.warn(`[Auth] Token rejected: ${err.code || err.message}`);
    return res.status(401).json({
      error: 'Invalid or expired session. Sign in again.'
    });
  }
}

module.exports = { requireAuth };
