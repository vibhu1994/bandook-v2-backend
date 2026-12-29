// =====================================================================
// Personal settings: auto-rename switch, description text, title length,
// and which packs are switched on.
// =====================================================================

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const { HttpError } = require('../errors');
const { pickQuote, buildDescriptionBlock, descriptionTextFor } = require('../renamer');
const { CATEGORIES } = require('../sports');

const { limit, MINUTE } = require('../rateLimit');

const router = express.Router();
const MAX_DESCRIPTION_LENGTH = 500;

async function loadSettings(userId) {
  const { rows: [s] } = await db.query(
    `SELECT auto_rename, custom_description, max_title_length, description_mode, auto_rename_categories,
            ARRAY(SELECT pack_id FROM user_packs WHERE user_id = $1 ORDER BY pack_id) AS pack_ids
       FROM user_settings WHERE user_id = $1`,
    [userId]
  );
  return s;
}

router.get('/api/settings', requireAuth, async (req, res) => {
  res.json(await loadSettings(req.user.id));
});

// Update any subset of the three simple settings.
// Validation lives HERE, on the server, even though the frontend will also
// check: anyone can send requests to the API directly, skipping the frontend.
router.put('/api/settings', requireAuth, async (req, res) => {
  const { auto_rename, custom_description, max_title_length, description_mode, auto_rename_categories } = req.body;
  const updates = {};

  if (auto_rename !== undefined) {
    if (typeof auto_rename !== 'boolean') throw new HttpError(400, 'auto_rename must be true or false');
    updates.auto_rename = auto_rename;
  }
  if (custom_description !== undefined) {
    if (custom_description !== null && typeof custom_description !== 'string') {
      throw new HttpError(400, 'custom_description must be text');
    }
    const text = (custom_description || '').trim();
    if (text.length > MAX_DESCRIPTION_LENGTH) {
      throw new HttpError(400, `Description can be at most ${MAX_DESCRIPTION_LENGTH} characters`);
    }
    updates.custom_description = text || null;   // empty = use each pack's own text
  }
  if (max_title_length !== undefined) {
    if (!Number.isInteger(max_title_length) || max_title_length < 20 || max_title_length > 1000) {
      throw new HttpError(400, 'max_title_length must be a whole number between 20 and 1000');
    }
    updates.max_title_length = max_title_length;
  }

  if (description_mode !== undefined) {
    if (!['full', 'credit', 'none'].includes(description_mode)) {
      throw new HttpError(400, 'description_mode must be full, credit or none');
    }
    updates.description_mode = description_mode;
  }

  if (auto_rename_categories !== undefined) {
    const valid = Array.isArray(auto_rename_categories)
      && auto_rename_categories.length > 0
      && auto_rename_categories.every(c => CATEGORIES.includes(c));
    if (!valid) {
      throw new HttpError(400, 'Choose at least one activity type (to stop all automatic renames, switch auto-rename off)');
    }
    updates.auto_rename_categories = [...new Set(auto_rename_categories)];
  }

  const columns = Object.keys(updates);
  if (columns.length) {
    // Build "SET a = $2, b = $3" from the keys present. Only our own fixed
    // column names (from the checks above) go into the SQL text; user values
    // always travel separately as $ parameters.
    const setSql = columns.map((c, i) => `${c} = $${i + 2}`).join(', ');
    await db.query(
      `UPDATE user_settings SET ${setSql}, updated_at = now() WHERE user_id = $1`,
      [req.user.id, ...columns.map(c => updates[c])]
    );
  }
  res.json(await loadSettings(req.user.id));
});

// Replace the set of enabled packs:  { "pack_ids": [1, 4] }
router.put('/api/settings/packs', requireAuth, async (req, res) => {
  const ids = req.body.pack_ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(Number.isInteger)) {
    throw new HttpError(400, 'Choose at least one pack');
  }

  // Every id must be an approved pack with quotes, or the user's own pack.
  const { rows: valid } = await db.query(
    `SELECT id FROM packs p
      WHERE id = ANY($1::bigint[])
        AND (status = 'approved' OR created_by = $2)
        AND EXISTS (SELECT 1 FROM quotes q WHERE q.pack_id = p.id)`,
    [ids, req.user.id]
  );
  if (valid.length !== new Set(ids).size) {
    throw new HttpError(400, 'Some of those packs are unavailable or have no quotes yet');
  }

  // Delete-then-insert inside a transaction = "replace the whole set".
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM user_packs WHERE user_id = $1', [req.user.id]);
    await client.query(
      `INSERT INTO user_packs (user_id, pack_id) SELECT $1, unnest($2::bigint[])`,
      [req.user.id, valid.map(v => v.id)]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json(await loadSettings(req.user.id));
});

// "What would my next title look like?" Picks a quote WITHOUT renaming
// anything, so users can try settings out.
router.get('/api/settings/preview', requireAuth, limit('preview', 60, MINUTE), async (req, res) => {
  const s = await loadSettings(req.user.id);
  const quote = await pickQuote(req.user.id, s.max_title_length);
  if (!quote) throw new HttpError(409, 'No quotes match your settings', 'NO_QUOTES');
  res.json({
    name: quote.text,
    description: s.description_mode === 'none' ? null : buildDescriptionBlock(quote, descriptionTextFor(s, quote)),
    pack: quote.pack_name,
  });
});

module.exports = router;
