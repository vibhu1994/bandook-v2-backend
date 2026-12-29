// =====================================================================
// Login with Strava (OAuth), step by step.
// =====================================================================
//
//   Browser                     Bandook backend                 Strava
//   -------                     ---------------                 ------
//   1. click "Connect"  ---->  GET /auth/strava/login
//                              make random "state", save it in a
//                              short-lived cookie, redirect   ---->  consent screen
//   2. athlete clicks "Authorize" on Strava
//                       <---------------------------------------  redirect to
//                              GET /auth/strava/callback?code=...&state=...&scope=...
//   3.                         check state matches the cookie
//                              exchange code for tokens ------->  POST /oauth/token
//                                                     <-------  tokens + athlete
//                              create/update user in DB
//   4.                  <----  redirect to the frontend with a Bandook session token
//
// Difference from v1: v1 sent Strava's code to the FRONTEND, which posted it
// to the backend. Here Strava redirects straight to the backend, so the
// client secret and Strava tokens never pass through the browser at all.
//
// What "state" protects against: without it, an attacker could trick your
// browser into finishing a login with THEIR Strava code, quietly logging you
// into their account. The random state, tied to your browser by a cookie,
// proves the login was started by you, in this browser.

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const strava = require('../strava');
const { upsertFromStrava } = require('../users');
const { createSessionToken } = require('../auth');

const { limit, MINUTE } = require('../rateLimit');

const router = express.Router();
const loginLimit = limit('login', 20, 10 * MINUTE, req => `ip:${req.ip}`);

const STATE_COOKIE = 'bandook_oauth_state';

// Send the user back to the frontend. The session token goes in the URL
// *fragment* (after #), which browsers never send to any server, so it
// doesn't end up in server logs. The frontend reads it, stores it, and wipes
// it from the address bar.
function backToFrontend(res, params) {
  res.redirect(`${config.FRONTEND_URL}/auth/callback#${new URLSearchParams(params)}`);
}

// Step 1
router.get('/auth/strava/login', loginLimit, (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(STATE_COOKIE, state, {
    httpOnly: true,                // page JavaScript can't read it
    secure: config.BACKEND_URL.startsWith('https'),
    sameSite: 'lax',               // still sent when Strava redirects back here
    maxAge: 10 * 60 * 1000,        // 10 minutes to finish logging in
  });
  res.redirect(strava.authorizeUrl(state));
});

// Steps 3 and 4
router.get('/auth/strava/callback', loginLimit, async (req, res) => {
  const { code, state, scope, error } = req.query;
  const expectedState = req.cookies[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE);

  if (error) {
    // e.g. error=access_denied when the athlete clicks "Cancel"
    return backToFrontend(res, { error: 'Strava login was cancelled' });
  }
  if (!state || !expectedState || state !== expectedState) {
    return backToFrontend(res, { error: 'Login link expired or invalid, please try again' });
  }
  if (!strava.hasRequiredScopes(scope)) {
    return backToFrontend(res, {
      error: 'Bandook needs permission to view and edit your activities. Please tick both boxes on the Strava screen.',
    });
  }

  try {
    const stravaResponse = await strava.exchangeCode(code);
    const { userId } = await upsertFromStrava(stravaResponse);
    backToFrontend(res, { token: createSessionToken(userId) });
  } catch (err) {
    console.error('[AUTH] callback failed:', err.message);
    // A 403 here is usually Strava's athlete limit (10 on your current tier).
    const msg = err.stravaStatus === 403
      ? 'Bandook has reached its Strava user limit. Please try again later.'
      : 'Could not complete Strava login, please try again';
    backToFrontend(res, { error: msg });
  }
});

module.exports = router;
