// =====================================================================
// Per-user Strava tokens: store, load, refresh.
// =====================================================================
// This file replaces v1's tokens.json + getFreshAccessToken(). The difference:
// every function takes a userId, so 20 users each have their own tokens.

const db = require('./db');
const strava = require('./strava');
const { encrypt, decrypt } = require('./crypto');
const { HttpError } = require('./errors');

// Refresh a bit BEFORE expiry, so a token can't expire in the middle of a
// request. v1 used 2 minutes; 5 is safer for slow webhook handling.
const REFRESH_MARGIN_SECONDS = 5 * 60;

// Save tokens for a user (encrypted). Used after login and after refresh.
async function saveTokens(userId, { access_token, refresh_token, expires_at }, client = db) {
  await client.query(
    `UPDATE users
        SET strava_access_token = $2,
            strava_refresh_token = $3,
            strava_token_expires_at = to_timestamp($4)
      WHERE id = $1`,
    [userId, encrypt(access_token), encrypt(refresh_token), expires_at]
  );
}

// Forget a user's tokens (after disconnect, or if Strava says they're revoked).
async function clearTokens(userId) {
  await db.query(
    `UPDATE users
        SET strava_access_token = NULL, strava_refresh_token = NULL, strava_token_expires_at = NULL
      WHERE id = $1`,
    [userId]
  );
}

// ---------------------------------------------------------------------
// The concurrency problem, and the fix
// ---------------------------------------------------------------------
// Imagine a user's token is about to expire and TWO things happen at once:
// a webhook arrives AND the user clicks "Rename" on the dashboard. Both see
// "token expiring", both call Strava's refresh endpoint with the SAME refresh
// token. Strava rotates refresh tokens: the first call gets a new one and the
// old one dies instantly, so the second call fails, and we might even save the
// failure and lock the user out.
//
// Fix: remember the in-progress lookup per user in a Map. If a second caller
// arrives while the first is still working, it waits for the SAME promise
// instead of starting its own. (A promise is like a std::future: a value that
// will be available later. Everyone awaiting it gets the same result.)
//
// This works because our server is a single process. If we ever ran several
// server instances, we'd need a database-level lock instead.
const inFlight = new Map();   // userId -> Promise<accessToken>

function getAccessToken(userId) {
  if (inFlight.has(userId)) return inFlight.get(userId);

  const promise = loadOrRefresh(userId).finally(() => inFlight.delete(userId));
  inFlight.set(userId, promise);
  return promise;
}

async function loadOrRefresh(userId) {
  const { rows } = await db.query(
    `SELECT strava_access_token, strava_refresh_token,
            EXTRACT(EPOCH FROM strava_token_expires_at)::bigint AS expires_at
       FROM users WHERE id = $1`,
    [userId]
  );
  const row = rows[0];
  if (!row || !row.strava_refresh_token) {
    throw new HttpError(401, 'Strava is not connected for this account', 'STRAVA_NOT_CONNECTED');
  }

  const now = Math.floor(Date.now() / 1000);
  if (Number(row.expires_at) - now > REFRESH_MARGIN_SECONDS) {
    return decrypt(row.strava_access_token);   // still fresh, use as is
  }

  console.log(`[TOKEN] user ${userId}: access token expiring, refreshing`);
  try {
    const fresh = await strava.refreshTokens(decrypt(row.strava_refresh_token));
    await saveTokens(userId, fresh);
    return fresh.access_token;
  } catch (err) {
    // 400/401 from Strava = the user revoked access (e.g. removed Bandook in
    // their Strava settings). Clear the dead tokens so we stop retrying.
    if (err.stravaStatus === 400 || err.stravaStatus === 401) {
      await clearTokens(userId);
      throw new HttpError(401, 'Strava access was revoked; please reconnect', 'STRAVA_NOT_CONNECTED');
    }
    throw err;   // anything else (network, Strava down): let it bubble up
  }
}

module.exports = { saveTokens, clearTokens, getAccessToken };
