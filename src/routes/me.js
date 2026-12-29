// =====================================================================
// Routes about the logged-in user. All of them require login.
// =====================================================================

const express = require('express');
const db = require('../db');
const strava = require('../strava');
const { requireAuth } = require('../auth');
const { clearTokens } = require('../tokens');
const { decrypt } = require('../crypto');
const { deleteUser } = require('../users');

const router = express.Router();

// Who am I? The frontend calls this on page load to decide what to show.
router.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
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

// Delete my account: revoke Strava access, then remove everything Bandook
// stores about me (see deleteUser in src/users.js).
router.delete('/api/me', requireAuth, async (req, res) => {
  const { rows } = await db.query('SELECT strava_refresh_token FROM users WHERE id = $1', [req.user.id]);
  const refresh = rows[0]?.strava_refresh_token;
  if (refresh) {
    try { await strava.revokeToken(decrypt(refresh)); }
    catch (err) { console.error(`[AUTH] revoke failed for user ${req.user.id}:`, err.message); }
  }
  await deleteUser(req.user.id);
  res.json({ success: true });
});

module.exports = router;
