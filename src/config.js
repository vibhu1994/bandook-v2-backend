// =====================================================================
// Configuration — every setting the server needs, read from .env in ONE place.
// =====================================================================
// Why one place: if a setting is missing, we want to crash immediately at
// startup with a clear message, not hours later inside a webhook handler.

require('dotenv').config();

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required setting ${name}. See .env.example.`);
  }
  return value;
}

const PORT = Number(process.env.PORT) || 5000;

// The public address of THIS backend. Strava sends users back here after
// login, so it must be reachable from the user's browser.
//   * On Render: set BACKEND_URL=https://<your-service>.onrender.com
//   * In GitHub Codespaces: worked out automatically. Codespaces gives each
//     forwarded port a public-ish address built from these two variables.
function detectBackendUrl() {
  if (process.env.BACKEND_URL) return process.env.BACKEND_URL.replace(/\/$/, '');
  const { CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN } = process.env;
  if (CODESPACE_NAME && GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
    return `https://${CODESPACE_NAME}-${PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
  }
  return `http://localhost:${PORT}`;
}

const BACKEND_URL = detectBackendUrl();
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

module.exports = {
  PORT,
  IS_PRODUCTION,
  BACKEND_URL,

  // Where to send the user after a successful login. Until the real frontend
  // exists (Step 5), this defaults to a small test page served by the backend.
  FRONTEND_URL: (process.env.FRONTEND_URL || `${BACKEND_URL}/dev`).replace(/\/$/, ''),

  // From strava.com/settings/api
  STRAVA_CLIENT_ID: required('STRAVA_CLIENT_ID'),
  STRAVA_CLIENT_SECRET: required('STRAVA_CLIENT_SECRET'),

  // Strava announced a new API address (api-v3.strava.com, available from
  // Jan 4, 2027). Keeping it in a setting means switching is a config change,
  // not a code change.
  STRAVA_API_BASE: process.env.STRAVA_API_BASE || 'https://www.strava.com/api/v3',

  // Secret used to sign Bandook login tokens (see src/auth.js).
  JWT_SECRET: required('JWT_SECRET'),

  // 32-byte key used to encrypt Strava tokens before storing them in the
  // database (see src/crypto.js). Generate both secrets with: npm run secrets
  TOKEN_ENCRYPTION_KEY: required('TOKEN_ENCRYPTION_KEY'),

  // Your Strava athlete id. Whoever logs in with this id becomes admin.
  ADMIN_STRAVA_ATHLETE_ID: process.env.ADMIN_STRAVA_ATHLETE_ID
    ? Number(process.env.ADMIN_STRAVA_ATHLETE_ID)
    : null,
};
