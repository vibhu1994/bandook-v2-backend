// =====================================================================
// Bandook login sessions — "who is making this request?"
// =====================================================================
// After someone logs in with Strava, we give their browser a Bandook token: a
// JWT ("JSON Web Token"). The browser sends it back on every request in the
// header   Authorization: Bearer <jwt>
//
// What a JWT is, in algorithm terms:
//     payload   = {"sub": 7, "exp": 1767000000}     <- user id 7, expiry time
//     signature = HMAC_SHA256(JWT_SECRET, payload)
//     token     = base64(header) . base64(payload) . base64(signature)
// Anyone can READ the payload (it's only base64), but nobody can CHANGE it
// (say, to user 8) without the secret, because the signature wouldn't match.
// So the server can trust the user id without storing sessions anywhere.
//
// Why a token in a header and not a cookie: the frontend and backend will
// live on different domains (e.g. a static host and onrender.com). Browsers
// increasingly block cookies across domains, but a header always works.

const jwt = require('jsonwebtoken');
const db = require('./db');
const { JWT_SECRET } = require('./config');
const { HttpError } = require('./errors');

const SESSION_DAYS = 30;

function createSessionToken(userId) {
  // jsonwebtoken expects "sub" (subject) as a string.
  return jwt.sign({ sub: String(userId) }, JWT_SECRET, { expiresIn: `${SESSION_DAYS}d` });
}

// Express "middleware": a function that runs BEFORE a route handler. If it
// calls next(), the request continues; if it throws, the request stops with
// an error. Put requireAuth in front of any route that needs a logged-in user:
//     router.get('/api/me', requireAuth, handler)
// Inside the handler, req.user is the logged-in user's database row.
async function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const match = header.match(/^Bearer (.+)$/);
  if (!match) throw new HttpError(401, 'Please log in', 'NOT_LOGGED_IN');

  req.user = await loadUserFromToken(match[1]);
  next();
}

// Like requireAuth, but logged-out visitors are allowed through too
// (req.user is then null). Used by pages anyone can see, such as the pack
// store, that show a little extra when you're logged in.
async function optionalAuth(req, res, next) {
  const match = (req.get('Authorization') || '').match(/^Bearer (.+)$/);
  req.user = null;
  if (match) {
    try { req.user = await loadUserFromToken(match[1]); } catch { /* treat as logged out */ }
  }
  next();
}

async function loadUserFromToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);   // checks signature AND expiry
  } catch {
    throw new HttpError(401, 'Your session has expired, please log in again', 'NOT_LOGGED_IN');
  }

  // Re-check the database on every request, so a deleted user's old token
  // stops working immediately. One indexed lookup costs ~1 ms.
  const { rows } = await db.query(
    `SELECT id, strava_athlete_id, display_name, profile_photo_url, is_admin,
            (strava_refresh_token IS NOT NULL) AS strava_connected
       FROM users WHERE id = $1`,
    [payload.sub]
  );
  if (!rows[0]) throw new HttpError(401, 'Account not found', 'NOT_LOGGED_IN');
  return rows[0];
}

// Use AFTER requireAuth:  router.post('/api/admin/...', requireAuth, requireAdmin, handler)
function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) throw new HttpError(403, 'Admins only');
  next();
}

module.exports = { createSessionToken, requireAuth, optionalAuth, requireAdmin };
