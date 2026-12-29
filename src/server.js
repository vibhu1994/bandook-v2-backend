// =====================================================================
// Bandook v2 server — the entry point (`npm start` / `npm run dev`).
// =====================================================================
// Express is a web framework: you register "routes" (method + path ->
// handler function), and Express calls the right handler for each request.
// This file just wires the pieces together; the logic lives in other files.

const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { HttpError } = require('./errors');

const app = express();

// Render and Codespaces sit behind a proxy; this tells Express to trust it
// for things like the client's IP and https detection.
app.set('trust proxy', 1);

// ---- Middleware: runs on every request, in this order ----

// CORS: browsers block a page on one domain from calling an API on another
// domain unless the API explicitly allows it. v1 allowed EVERY website
// (cors() with no options). v2 allows only our own frontend.
// An "origin" is scheme + host + port, e.g. https://bandook.pages.dev
app.use(cors({ origin: [new URL(config.FRONTEND_URL).origin, new URL(config.BACKEND_URL).origin] }));
app.use(express.json({ limit: '1mb' }));   // parse JSON request bodies into req.body
app.use(cookieParser());                    // parse cookies into req.cookies (used by login)

// ---- Routes ----

// Health check for the keep-awake pinger (Step 7). Deliberately does NOT touch
// the database: pinging Neon every 10 minutes would keep it awake 24/7 and use
// up the free monthly compute allowance.
app.get('/health', (req, res) => res.json({ ok: true }));

app.use(require('./routes/auth'));
app.use(require('./routes/me'));
app.use(require('./routes/activities'));
app.use(require('./routes/packs'));
app.use(require('./routes/settings'));
app.use(require('./routes/webhook'));
app.use(require('./routes/my-packs'));
app.use(require('./routes/admin'));

// Temporary test page until the real frontend exists (Step 5). Never served
// in production.
if (!config.IS_PRODUCTION) {
  app.get(/^\/dev(\/.*)?$/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'dev.html')));
}

// Anything else: 404
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ---- Error handler ----
// Express 5 automatically catches errors thrown inside async handlers and
// sends them here (Express 4, which v1's style comes from, needed try/catch in
// every route). HttpErrors become clean responses; anything unexpected is
// logged in full and the user gets a generic message.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error(`[ERROR] ${req.method} ${req.path}:`, err);
  res.status(500).json({ error: 'Something went wrong on our side' });
});

// Bring the database up to date (new tables/columns), THEN start serving.
// If the database can't be reached, crash loudly instead of half-working.
require('./migrate').applySchema()
  .then(() => {
    console.log('[SERVER] database schema is up to date');
    app.listen(config.PORT, '0.0.0.0', () => {
      console.log(`[SERVER] Listening on port ${config.PORT}`);
      console.log(`[SERVER] Public URL: ${config.BACKEND_URL}`);
      console.log(`[SERVER] Strava callback domain must be: ${new URL(config.BACKEND_URL).hostname}`);
    });
  })
  .catch(err => {
    console.error('[SERVER] could not prepare the database:', err.message);
    process.exit(1);
  });
