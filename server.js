const express = require('express');
const cors = require('cors');
const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from the server root
dotenv.config({ path: path.join(__dirname, '.env') });

const brokerRoutes = require('./routes/broker');
const chartsRoutes = require('./routes/charts');
const socialRoutes = require('./routes/social');
const calendarRoutes = require('./routes/calendar');
const { createMt5Router } = require('./routes/mt5');
const mt5Store = require('./utils/mt5Store');
const { createRecorder } = require('./routes/recorder');
const recorderStore = require('./utils/recorderStore');
const { createTicketWatch } = require('./services/ticketWatch');
const { createNewsRouter } = require('./routes/news');
const { createNews, firestoreStore } = require('./calendar/refresh');
const { requireAuth } = require('./middleware/auth');
const firebase = require('./utils/firebase');

const http = require('http');
const { Server } = require('socket.io');

const app = express();
const PORT = process.env.PORT || 4000;
const server = http.createServer(app);

// Origins allowed to call this API from a browser. Wildcard CORS let any site on
// the internet make authenticated requests from a signed-in visitor's browser.
// Override in an environment where the domain differs by setting ALLOWED_ORIGINS
// to a comma-separated list.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || [
  'https://thetraderhub.co.uk',
  'https://www.thetraderhub.co.uk',
  'https://thetraderhub.web.app',
  'https://thetraderhub.firebaseapp.com',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://localhost:5055',
  'http://127.0.0.1:5055'
].join(',')).split(',').map(o => o.trim()).filter(Boolean);

// Requests with no Origin header (curl, server-to-server, health checks) are
// allowed: CORS only constrains browsers, and those callers still need a token.
// Firebase preview channels (thetraderhub--<channel>-<id>.web.app) can only be
// created by whoever controls this Firebase project, so they are safe to allow.
const PREVIEW_ORIGIN = /^https:\/\/thetraderhub--[a-z0-9-]+\.web\.app$/;
function corsOrigin(origin, callback) {
  if (!origin || ALLOWED_ORIGINS.includes(origin) || PREVIEW_ORIGIN.test(origin)) return callback(null, true);
  console.warn(`[CORS] Blocked request from disallowed origin: ${origin}`);
  return callback(new Error('Origin not allowed by CORS'));
}

// Initialize Socket.io against the same allowlist
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ["GET", "POST"]
  }
});

app.use(cors({ origin: corsOrigin, credentials: true }));

// Parse incoming request payloads as JSON
app.use(express.json());
// Parse incoming urlencoded payloads for standard TradingView client requests
app.use(express.urlencoded({ extended: true }));

// Register API routes
app.use('/api/broker', brokerRoutes);
app.use('/api/charts', chartsRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/economic-calendar', calendarRoutes);
app.use('/api/news', createNewsRouter({ news: createNews({ store: firestoreStore() }) }));
app.use('/api/mt5', createMt5Router({ store: mt5Store.firestore(), requireAuth }));
const recorder = createRecorder({ store: recorderStore.firestore() });
app.use('/api/recorder', recorder.router);
const ticketWatch = createTicketWatch({ db: firebase.getDb, tell: recorder.alert, requireAuth });
app.use('/api/tickets', ticketWatch.router);

// Health check endpoint for sanity monitoring
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptimeSeconds: process.uptime(),
    firebase: firebase.isReady() ? 'ready' : `unavailable: ${firebase.getInitError()}`
  });
});

// A rejected origin is a client problem, not a server fault. Without this it
// surfaces as a generic 500 and sends you debugging the wrong thing.
app.use((err, req, res, next) => {
  if (err && err.message === 'Origin not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  return next(err);
});

// The old scheduled broker "sync" is gone. It decrypted stored broker passwords and
// wrote canned sample trades as if they were real. Trades now arrive from the MT5
// add-on through /api/mt5/ingest, so there is nothing to poll.

// Initialize social module with socket.io support
if (typeof socialRoutes.initSocial === 'function') {
  socialRoutes.initSocial(io);
}

// Group recorder: check every few minutes that no post has gone missing
recorder.start();
// Tickets: tell the owner when someone is waiting for an answer
ticketWatch.start();

// Start HTTP and WebSocket server listening
server.listen(PORT, () => {
  console.log(`┌──────────────────────────────────────────────────────────┐`);
  console.log(`│       THETRADERHUB SECURE WEBSOCKET BACKEND ACTIVE       │`);
  console.log(`├──────────────────────────────────────────────────────────┤`);
  console.log(`│  Port: ${PORT}                                              │`);
  console.log(`│  Environment: development                                │`);
  console.log(`│  Health: http://localhost:${PORT}/health                   │`);
  console.log(`└──────────────────────────────────────────────────────────┘`);
});
