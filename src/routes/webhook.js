// =====================================================================
// Strava webhook — Strava calls US when something happens.
// =====================================================================
// Instead of us asking Strava "anything new?" every few minutes (polling),
// Strava sends a POST to /webhook whenever any connected athlete creates,
// updates or deletes an activity, or revokes access. One subscription covers
// ALL users of the app; the event's owner_id says whose activity it is.
//
// v1 compared owner_id with ONE hard-coded athlete id (STRAVA_ATHLETE_ID).
// v2 looks the athlete up in the users table: that's the multi-user part.

const express = require('express');
const db = require('../db');
const config = require('../config');
const { renameActivity } = require('../renamer');
const { deleteUser } = require('../users');
const { allow, MINUTE } = require('../rateLimit');

// Protection against floods of fake events (webhooks aren't signed, and
// athlete ids are public on Strava profiles):
//   * the same activity is handled at most once per 10 minutes
//   * at most 10 activity events per athlete per hour (real runners don't
//     upload more than that)
//   * at most 60 webhook renames per 15 minutes for the whole app, so even a
//     flood can't use more than part of the shared Strava budget
// Anything over these limits is skipped; the hourly sweep catches up on
// genuine activities later, so nothing real is lost.
const recentlySeen = new Map();   // activity id -> time first seen
const DEDUPE_MS = 10 * MINUTE;

const router = express.Router();

// (1) Verification handshake: when the subscription is created (Step 7),
// Strava calls GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
// and we must echo the challenge back within 2 seconds.
router.get('/webhook', (req, res) => {
  const ok = req.query['hub.mode'] === 'subscribe'
    && config.STRAVA_WEBHOOK_VERIFY_TOKEN
    && req.query['hub.verify_token'] === config.STRAVA_WEBHOOK_VERIFY_TOKEN;
  if (!ok) return res.status(403).json({ error: 'Verification failed' });
  console.log('[WEBHOOK] subscription verified');
  res.json({ 'hub.challenge': req.query['hub.challenge'] });
});

// (2) Events. Answer 200 IMMEDIATELY (Strava allows 2 seconds), then do the
// slow work afterwards. Same pattern as v1.
router.post('/webhook', (req, res) => {
  res.status(200).send('EVENT_RECEIVED');
  handleEvent(req.body || {}).catch(err =>
    console.error('[WEBHOOK] error handling event:', err.message));
});

async function handleEvent(event) {
  const { object_type, aspect_type, object_id, owner_id, subscription_id, updates } = event;
  console.log(`[WEBHOOK] ${object_type} ${aspect_type} id=${object_id} owner=${owner_id}`);

  // Strava webhooks carry no signature, so anyone could POST fake events here.
  // Two defences: (a) if we know our subscription id, ignore other ids;
  // (b) we never trust the event's content. We only treat it as a hint and
  // fetch the real activity from Strava with the user's own token.
  if (config.STRAVA_WEBHOOK_SUBSCRIPTION_ID && Number(subscription_id) !== config.STRAVA_WEBHOOK_SUBSCRIPTION_ID) {
    console.warn('[WEBHOOK] ignoring event for unknown subscription', subscription_id);
    return;
  }

  // Whose event is it?
  const { rows: [user] } = await db.query(
    `SELECT u.id, s.auto_rename, s.auto_rename_categories
       FROM users u JOIN user_settings s ON s.user_id = u.id
      WHERE u.strava_athlete_id = $1 AND u.strava_refresh_token IS NOT NULL`,
    [owner_id]
  );
  if (!user) return;   // not a (connected) Bandook user

  // The athlete removed Bandook from their Strava settings: treat it as
  // "delete my account" and remove everything Bandook stored about them.
  if (object_type === 'athlete' && updates?.authorized === 'false') {
    await deleteUser(user.id);
    console.log(`[WEBHOOK] athlete ${owner_id} removed Bandook; their data was deleted`);
    return;
  }

  // A new activity: rename it if the user wants that and it has a default name.
  if (object_type === 'activity' && aspect_type === 'create' && user.auto_rename) {
    const now = Date.now();
    for (const [id, t] of recentlySeen) if (now - t > DEDUPE_MS) recentlySeen.delete(id);
    if (recentlySeen.has(String(object_id))) return;   // duplicate / retry
    recentlySeen.set(String(object_id), now);

    if (!allow(`webhook:athlete:${owner_id}`, 10, 60 * MINUTE) || !allow('webhook:global', 60, 15 * MINUTE)) {
      console.warn(`[WEBHOOK] rate limit hit; skipping activity ${object_id} (the hourly sweep will catch real ones)`);
      return;
    }

    // Give Strava a moment to finish processing the upload (v1 did this too).
    await new Promise(r => setTimeout(r, 2000));
    try {
      const result = await renameActivity(user.id, object_id, 'webhook', {
        onlyIfDefault: true,
        onlyCategories: user.auto_rename_categories,
      });
      if (!result.renamed) console.log(`[WEBHOOK] skipped activity ${object_id}: ${result.reason}`);
    } catch (err) {
      // 404 = an "Only You" activity Bandook isn't allowed to see, or a fake
      // event for an activity that isn't this athlete's. Nothing to do.
      if (err.status === 404) console.log(`[WEBHOOK] activity ${object_id} not visible to Bandook; skipped`);
      else throw err;
    }
  }
}

module.exports = router;
