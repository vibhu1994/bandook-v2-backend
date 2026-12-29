// =====================================================================
// Talking to Strava — every HTTP call to Strava goes through this file.
// =====================================================================
// Two kinds of calls:
//   1. OAuth calls (www.strava.com/oauth/...): log in, refresh, revoke.
//      These use our app's client_id + client_secret.
//   2. API calls (/api/v3/...): read and rename activities.
//      These use ONE USER's access token, sent in the Authorization header
//      ("Authorization: Bearer <token>"). Strava requires the header form for
//      all requests from June 2027; v1 already did this, and we keep it.
//
// We use fetch(), which is built into Node 20+. No extra library needed
// (v1 used axios; fetch does the same job).

const config = require('./config');
const { HttpError } = require('./errors');

const OAUTH_BASE = 'https://www.strava.com/oauth';

// Scopes = permissions we ask the athlete for on Strava's consent screen.
// Ask for the LEAST that does the job:
//   activity:read  : activities visible to Everyone/Followers. It does NOT
//                    include "Only You" activities or the hidden parts of
//                    routes inside privacy zones (which can reveal where
//                    someone lives). Bandook never needs those.
//   activity:write : rename activities (the whole point of Bandook)
// Trade-off: "Only You" activities can't be renamed.
const REQUIRED_SCOPES = ['activity:read', 'activity:write'];

// Build the Strava consent-screen URL we redirect the browser to.
function authorizeUrl(state) {
  const params = new URLSearchParams({
    client_id: config.STRAVA_CLIENT_ID,
    redirect_uri: `${config.BACKEND_URL}/auth/strava/callback`,
    response_type: 'code',
    approval_prompt: 'auto',          // don't re-ask if they already approved
    scope: REQUIRED_SCOPES.join(','),
    state,                            // anti-forgery value, see routes/auth.js
  });
  return `${OAUTH_BASE}/authorize?${params}`;
}

// Strava sends back the scopes the athlete actually granted. They can untick
// boxes on the consent screen, so we must check rather than assume.
function hasRequiredScopes(grantedScopeString) {
  const granted = new Set((grantedScopeString || '').split(','));
  // activity:read_all is a superset of activity:read (older logins have it).
  const canRead = granted.has('activity:read') || granted.has('activity:read_all');
  return canRead && granted.has('activity:write');
}

// POST to an OAuth endpoint with form-encoded fields, return parsed JSON.
async function oauthPost(path, fields, extraHeaders = {}) {
  const res = await fetch(`${OAUTH_BASE}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders },
    body: new URLSearchParams(fields),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    // Keep Strava's status so callers can tell "token revoked" (400/401) from
    // "Strava is down" (5xx).
    const err = new Error(`Strava OAuth ${path} failed: ${res.status} ${text}`);
    err.stravaStatus = res.status;
    throw err;
  }
  return body;
}

// Step 3 of login: swap the one-time "code" for tokens + athlete profile.
function exchangeCode(code) {
  return oauthPost('token', {
    client_id: config.STRAVA_CLIENT_ID,
    client_secret: config.STRAVA_CLIENT_SECRET,
    code,
    grant_type: 'authorization_code',
  });
}

// Access tokens expire after 6 hours; the refresh token gets a new one.
// IMPORTANT: Strava may also return a NEW refresh token, and the old one stops
// working immediately. Always save whatever comes back.
function refreshTokens(refreshToken) {
  return oauthPost('token', {
    client_id: config.STRAVA_CLIENT_ID,
    client_secret: config.STRAVA_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

// "Disconnect Bandook": tell Strava to invalidate this user's tokens. Uses the
// newer /oauth/revoke endpoint (the old /oauth/deauthorize retires June 2027).
// Auth is HTTP Basic: base64("client_id:client_secret").
function revokeToken(token) {
  const basic = Buffer.from(`${config.STRAVA_CLIENT_ID}:${config.STRAVA_CLIENT_SECRET}`).toString('base64');
  return oauthPost('revoke', { token }, { Authorization: `Basic ${basic}` });
}

// Generic API call with one user's access token.
async function api(accessToken, method, path, { query, body } = {}) {
  const url = new URL(config.STRAVA_API_BASE + path);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  // Log how much of the shared rate limit is used (e.g. "45,812" means
  // 45 of the 15-minute budget and 812 of the daily budget). All users share
  // ONE budget per app, so this is worth watching as users grow.
  const usage = res.headers.get('x-ratelimit-usage');
  if (usage) console.log(`[STRAVA] ${method} ${path} -> ${res.status} (rate usage ${usage})`);

  if (res.status === 429) throw new HttpError(503, 'Strava rate limit reached, try again in a few minutes', 'STRAVA_RATE_LIMIT');
  if (res.status === 401) throw new HttpError(401, 'Strava rejected the token; please reconnect', 'STRAVA_NOT_CONNECTED');
  // 403/404: the activity doesn't exist, or belongs to someone else.
  if (res.status === 403 || res.status === 404) throw new HttpError(404, 'Activity not found on your Strava account');
  if (!res.ok) throw new HttpError(502, `Strava error ${res.status}: ${await res.text()}`);
  return res.json();
}

module.exports = { authorizeUrl, hasRequiredScopes, exchangeCode, refreshTokens, revokeToken, api };
