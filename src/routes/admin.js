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

// Official packs (Bollywood, Harry Potter, Dota 2), for the admin's
// "Official packs" screen.
router.get('/api/admin/official-packs', ...admin, async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id, p.slug, p.name, p.description, p.status, p.updated_at,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int AS quote_count
       FROM packs p WHERE p.is_official ORDER BY p.id`
  );
  res.json(rows);
});

// One pack with its quotes, for reviewing or editing. (Admins pass
// loadPackForEditor's permission check even though they aren't the author.)
// Bollywood has 12,799 quotes, too many to send at once, so this returns
// one "page": ?offset=0&limit=100, with optional ?q=search text.
router.get('/api/admin/packs/:id', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const q = (req.query.q || '').trim();

  // ILIKE = case-insensitive LIKE; % matches any characters. COUNT(*) OVER ()
  // returns the total number of matches on every row, so one query gives
  // both the page and the total (for "showing 1-100 of 12,799").
  const { rows } = await db.query(
    `SELECT id, text, source, attribution, year, COUNT(*) OVER () AS total
       FROM quotes
      WHERE pack_id = $1
        AND ($2 = '' OR text ILIKE '%' || $2 || '%' OR source ILIKE '%' || $2 || '%')
      ORDER BY id
      LIMIT $3 OFFSET $4`,
    [pack.id, q, limit, offset]
  );
  res.json({
    ...pack,
    quotes: rows.map(({ total, ...quote }) => quote),
    page: { offset, limit, total: rows[0] ? Number(rows[0].total) : 0, q },
  });
});

// ---- Managing official packs (CSV uploads land here) ----

router.put('/api/admin/packs/:id', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.adminUpdateOfficialPack(pack, req.user, req.body));
});

// { "quotes": [ ... ] }. The frontend reads the CSV and sends rows in
// batches of up to 500 to this endpoint.
router.post('/api/admin/packs/:id/quotes', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.adminAddQuotes(pack, req.user, req.body.quotes));
});

router.delete('/api/admin/packs/:id/quotes/:quoteId', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  await packs.adminDeleteQuote(pack, req.user, req.params.quoteId);
  res.json({ success: true });
});

// Download any pack as CSV (backups, or editing in a spreadsheet).
router.get('/api/admin/packs/:id/quotes.csv', ...admin, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.attachment(`${pack.slug}.csv`).type('text/csv').send(await packs.exportCsv(pack.id));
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
