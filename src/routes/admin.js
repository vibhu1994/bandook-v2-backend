// =====================================================================
// Admin: review community packs, plus a few numbers about the app.
// =====================================================================
// Every route here has requireAuth + requireAdmin in front, so only the
// account matching ADMIN_STRAVA_ATHLETE_ID gets in.

const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../auth');
const packs = require('../packs');

const router = express.Router();
const admin = [requireAuth, requireAdmin];   // reusable "admins only" guard

// Review queue. ?status=pending (default) | approved | rejected | draft
router.get('/api/admin/packs', ...admin, async (req, res) => {
  const status = ['pending', 'approved', 'rejected', 'draft'].includes(req.query.status) ? req.query.status : 'pending';
  const { rows } = await db.query(
    `SELECT p.id, p.slug, p.name, p.description, p.status, p.submitted_at, p.reviewed_at, p.review_note,
            u.display_name AS created_by_name,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int AS quote_count
       FROM packs p LEFT JOIN users u ON u.id = p.created_by
      WHERE p.status = $1 AND NOT p.is_official
      ORDER BY p.submitted_at ASC NULLS LAST`,    // oldest submission first
    [status]
  );
  res.json(rows);
});

// Full pack with all quotes, for reviewing. (Admins pass loadPackForEditor's
// permission check even though they aren't the author.)
router.get('/api/admin/packs/:id', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  const { rows: quotes } = await db.query(
    'SELECT id, text, source, attribution, year FROM quotes WHERE pack_id = $1 ORDER BY id', [pack.id]
  );
  res.json({ ...pack, quotes });
});

// approve | reject | unpublish.  Body for reject/unpublish: { "note": "why" }
for (const action of ['approve', 'reject', 'unpublish']) {
  router.post(`/api/admin/packs/:id/${action}`, ...admin, async (req, res) => {
    const pack = await packs.loadPackForEditor(req.params.id, req.user);
    res.json(await packs.transition(pack, action, req.user, { note: req.body?.note }));
  });
}

// A few headline numbers for the admin page.
router.get('/api/admin/stats', ...admin, async (req, res) => {
  const { rows: [stats] } = await db.query(`
    SELECT
      (SELECT COUNT(*) FROM users)::int                                          AS users,
      (SELECT COUNT(*) FROM users WHERE strava_refresh_token IS NOT NULL)::int   AS connected_users,
      (SELECT COUNT(*) FROM packs WHERE status = 'pending')::int                 AS pending_packs,
      (SELECT COUNT(*) FROM rename_log WHERE created_at > now() - interval '7 days')::int AS renames_7d,
      (SELECT COUNT(*) FROM rename_log)::int                                     AS renames_total
  `);
  res.json(stats);
});

module.exports = router;
