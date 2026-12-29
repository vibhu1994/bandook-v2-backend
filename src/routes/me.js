// =====================================================================
// Routes about the logged-in user. All of them require login.
// =====================================================================

const express = require('express');
const db = require('../db');
const strava = require('../strava');
const { requireAuth } = require('../auth');
const { getAccessToken, clearTokens } = require('../tokens');
const { decrypt } = require('../crypto');

const router = express.Router();

// Who am I? The frontend calls this on page load to decide what to show.
router.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Recent activities straight from Strava, using THIS user's tokens.
// (Temporary home: Step 3 moves this into the rename feature. It's here now
// to prove per-user tokens work end to end.)
router.get('/api/activities', requireAuth, async (req, res) => {
  const token = await getAccessToken(req.user.id);
  const activities = await strava.api(token, 'GET', '/athlete/activities', { query: { per_page: 30 } });

  // Send only the fields the UI needs, not Strava's full objects.
  res.json(activities.map(a => ({
    id: a.id,
    name: a.name,
    sport_type: a.sport_type,
    start_date: a.start_date,
    distance_m: a.distance,
  })));
});

// Disconnect Bandook from Strava: revoke tokens at Strava, then forget them.
// The user row stays so their community packs keep their credit.
router.post('/api/me/disconnect', requireAuth, async (req, res) => {
  const { rows } = await db.query('SELECT strava_refresh_token FROM users WHERE id = $1', [req.user.id]);
  const refresh = rows[0]?.strava_refresh_token;
  if (refresh) {
    try {
      await strava.revokeToken(decrypt(refresh));
    } catch (err) {
      // Even if Strava is unreachable, still forget the tokens locally.
      console.error(`[AUTH] revoke failed for user ${req.user.id}:`, err.message);
    }
  }
  await clearTokens(req.user.id);
  res.json({ success: true });
});

module.exports = router;
