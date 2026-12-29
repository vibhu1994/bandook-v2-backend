// =====================================================================
// Activities and renaming, for the logged-in user.
// =====================================================================

const express = require('express');
const db = require('../db');
const strava = require('../strava');
const config = require('../config');
const { requireAuth } = require('../auth');
const { getAccessToken } = require('../tokens');
const { HttpError } = require('../errors');
const { isDefaultName, renameActivity, sweepUser, sweepAllUsers } = require('../renamer');
const { limit, MINUTE } = require('../rateLimit');

// Limits per user. Each of these calls Strava, and all users share one
// Strava budget, so no single person can use it all up.
const listLimit = limit('activities', 30, 10 * MINUTE);
const renameLimit = limit('rename', 20, 10 * MINUTE);
const sweepLimit = limit('sweep', 3, 60 * MINUTE);

const router = express.Router();

// Recent activities straight from Strava, using THIS user's tokens.
router.get('/api/activities', requireAuth, listLimit, async (req, res) => {
  const token = await getAccessToken(req.user.id);
  const activities = await strava.api(token, 'GET', '/athlete/activities', { query: { per_page: 30 } });

  // Send only the fields the UI needs. (Strava's API rules also say an
  // athlete's data may be shown only to that athlete, which is the case here.)
  res.json(activities.map(a => ({
    id: a.id,
    name: a.name,
    sport_type: a.sport_type,
    start_date: a.start_date,
    distance_m: a.distance,
    moving_time_s: a.moving_time,
    has_default_name: isDefaultName(a.name),
  })));
});

// Rename one activity now (manual: works even if it already has a custom name).
router.post('/api/activities/:id/rename', requireAuth, renameLimit, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) throw new HttpError(400, 'Invalid activity id');
  res.json(await renameActivity(req.user.id, req.params.id, 'manual'));
});

// "Rename my recent default-named activities" (v1's "Auto Rename" button).
router.post('/api/rename/sweep', requireAuth, sweepLimit, async (req, res) => {
  const results = await sweepUser(req.user.id, 'manual', { sinceHours: 24 * 14 });
  res.json({ renamed: results.filter(r => r.renamed), skipped: results.filter(r => !r.renamed) });
});

// This user's latest renames, for the dashboard history list.
router.get('/api/renames', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT r.strava_activity_id, r.old_name, r.new_name, r.trigger, r.created_at, p.name AS pack_name
       FROM rename_log r
       LEFT JOIN quotes q ON q.id = r.quote_id
       LEFT JOIN packs p ON p.id = q.pack_id
      WHERE r.user_id = $1
      ORDER BY r.created_at DESC
      LIMIT 20`,
    [req.user.id]
  );
  res.json(rows);
});

// Hourly catch-up for ALL users, called by a scheduled job (Step 7), not by
// people. Protected by a shared secret in a header instead of a login.
router.post('/internal/sweep', async (req, res) => {
  if (!config.INTERNAL_SECRET || req.get('X-Internal-Secret') !== config.INTERNAL_SECRET) {
    throw new HttpError(403, 'Forbidden');
  }
  res.json(await sweepAllUsers());
});

module.exports = router;
