// =====================================================================
// Browsing packs (the "store"). Anyone can browse; logged-in users also see
// which packs they've switched on. Creating/submitting packs is Step 4.
// =====================================================================

const express = require('express');
const db = require('../db');
const { optionalAuth } = require('../auth');
const { HttpError } = require('../errors');

const router = express.Router();

// All approved packs, official first, then by popularity.
router.get('/api/packs', optionalAuth, async (req, res) => {
  const userId = req.user?.id ?? null;
  const { rows } = await db.query(
    `SELECT p.id, p.slug, p.name, p.description, p.source_label, p.is_official,
            u.display_name AS created_by_name,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int       AS quote_count,
            (SELECT COUNT(*) FROM user_packs up WHERE up.pack_id = p.id)::int AS user_count,
            EXISTS (SELECT 1 FROM user_packs up
                     WHERE up.pack_id = p.id AND up.user_id = $1::bigint)     AS enabled
       FROM packs p
       LEFT JOIN users u ON u.id = p.created_by
      WHERE p.status = 'approved'
      ORDER BY p.is_official DESC, user_count DESC, p.name`,
    [userId]
  );
  // quote_count = 0 means "coming soon" (the Harry Potter / Dota 2 placeholders).
  res.json(rows.map(p => ({ ...p, coming_soon: p.quote_count === 0 })));
});

// One pack, with a random sample of its quotes as a preview.
router.get('/api/packs/:slug', optionalAuth, async (req, res) => {
  const { rows: [pack] } = await db.query(
    `SELECT p.*, u.display_name AS created_by_name,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int AS quote_count
       FROM packs p LEFT JOIN users u ON u.id = p.created_by
      WHERE p.slug = $1`,
    [req.params.slug]
  );

  // Unapproved packs are visible only to their author and to admins.
  // Say "not found" either way, so outsiders can't probe for hidden packs.
  const canSee = pack && (pack.status === 'approved'
    || req.user?.is_admin
    || (req.user && String(pack.created_by) === String(req.user.id)));
  if (!canSee) throw new HttpError(404, 'Pack not found');

  const { rows: sample } = await db.query(
    `SELECT text, source, attribution, year FROM quotes
      WHERE pack_id = $1 ORDER BY random() LIMIT 20`,
    [pack.id]
  );
  res.json({ ...pack, coming_soon: pack.quote_count === 0, sample });
});

// Public info about the creator (the admin account) for the About page:
// name, Strava avatar and profile link. Nothing private.
router.get('/api/creator', async (req, res) => {
  const { rows: [creator] } = await db.query(
    `SELECT display_name, profile_photo_url, strava_athlete_id
       FROM users WHERE is_admin ORDER BY id LIMIT 1`
  );
  res.json(creator
    ? { ...creator, strava_url: `https://www.strava.com/athletes/${creator.strava_athlete_id}` }
    : null);
});

module.exports = router;
