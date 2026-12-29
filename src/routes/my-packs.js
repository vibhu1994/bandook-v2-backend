// =====================================================================
// Authors: create, edit and submit your own packs.
// =====================================================================
// All logic and rules are in src/packs.js; these handlers only translate
// HTTP requests into calls to it.

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');
const packs = require('../packs');

const router = express.Router();

// My packs, any status (drafts, pending, rejected with the admin's note, ...)
router.get('/api/my/packs', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id, p.slug, p.name, p.status, p.review_note, p.submitted_at, p.reviewed_at, p.updated_at,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int AS quote_count
       FROM packs p
      WHERE p.created_by = $1 AND NOT p.is_official
      ORDER BY p.updated_at DESC`,
    [req.user.id]
  );
  res.json({ packs: rows, limits: packs.LIMITS });
});

router.post('/api/my/packs', requireAuth, async (req, res) => {
  res.status(201).json(await packs.createPack(req.user, req.body));
});

// One of my packs, with ALL its quotes (for the editor).
router.get('/api/my/packs/:id', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  const { rows: quotes } = await db.query(
    'SELECT id, text, source, attribution, year FROM quotes WHERE pack_id = $1 ORDER BY id',
    [pack.id]
  );
  res.json({ ...pack, quotes, limits: packs.LIMITS });
});

router.put('/api/my/packs/:id', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.updatePack(pack, req.body));
});

router.delete('/api/my/packs/:id', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  await packs.deletePack(pack);
  res.json({ success: true });
});

// Add quotes:  { "quotes": [ { "text": "...", "source": "...", "attribution": "...", "year": 2001 }, ... ] }
router.post('/api/my/packs/:id/quotes', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.addQuotes(pack, req.body.quotes));
});

router.delete('/api/my/packs/:id/quotes/:quoteId', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  await packs.deleteQuote(pack, req.params.quoteId);
  res.json({ success: true });
});

// Download my pack as CSV (same format as the upload template).
router.get('/api/my/packs/:id/quotes.csv', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.attachment(`${pack.slug}.csv`).type('text/csv').send(await packs.exportCsv(pack.id));
});

// Status changes by the author.
router.post('/api/my/packs/:id/submit', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.transition(pack, 'submit', req.user));
});

router.post('/api/my/packs/:id/withdraw', requireAuth, async (req, res) => {
  const pack = await packs.loadPackForEditor(req.params.id, req.user);
  res.json(await packs.transition(pack, 'withdraw', req.user));
});

module.exports = router;
