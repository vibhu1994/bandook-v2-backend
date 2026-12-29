// =====================================================================
// The renamer — picks a quote and renames a Strava activity with it.
// =====================================================================
// Used by three callers, recorded in rename_log.trigger:
//   'manual'  : user clicks "Rename" on an activity in the dashboard
//   'webhook' : Strava tells us a new activity was uploaded
//   'sweep'   : catch-up job that finds activities the webhook missed

const db = require('./db');
const config = require('./config');
const strava = require('./strava');
const { getAccessToken } = require('./tokens');
const { HttpError } = require('./errors');
const { categoryOf } = require('./sports');

// ---------------------------------------------------------------------
// 1. Which activities count as "still has Strava's boring default name"?
// ---------------------------------------------------------------------
// Automatic renames (webhook, sweep) only touch these, so an activity the
// athlete already named themselves is never overwritten. Manual renames
// ignore this check: if you click Rename, you mean it.
//
// Strava's defaults look like "<time of day> <sport>": "Morning Run",
// "Lunch Ride", "Evening Weight Training". We match that exact shape against
// a list of sports, rather than "anything starting with Evening", so that
// "Evening run with Priya" is left alone.
// (Strava localises names; an athlete using Strava in another language gets
// other words. Add them here if that ever matters.)
const TIMES_OF_DAY = ['Morning', 'Lunch', 'Afternoon', 'Evening', 'Night'];
const SPORTS = [
  'Run', 'Trail Run', 'Virtual Run', 'Treadmill Run',
  'Ride', 'Virtual Ride', 'Mountain Bike Ride', 'Gravel Ride', 'E-Bike Ride', 'E-Mountain Bike Ride',
  'Walk', 'Hike', 'Swim', 'Workout', 'Weight Training', 'Yoga', 'Pilates', 'HIIT',
  'Elliptical', 'Stair-Stepper', 'Rowing', 'Crossfit',
];
// Extra names v1 targeted (some come from watches/apps rather than Strava).
const OTHER_DEFAULT_NAMES = ['Run', 'Ride', 'Workout', 'Run Endurance', 'Race', 'Training', 'Long Ride'];

const DEFAULT_NAMES = new Set([
  ...TIMES_OF_DAY.flatMap(t => SPORTS.map(s => `${t} ${s}`)),   // all combinations
  ...OTHER_DEFAULT_NAMES,
]);

function isDefaultName(name) {
  return DEFAULT_NAMES.has((name || '').trim());
}

// ---------------------------------------------------------------------
// 2. Picking a quote
// ---------------------------------------------------------------------
// Two-stage random choice:
//   (a) pick one of the user's enabled packs uniformly at random,
//   (b) pick a random quote inside that pack.
// Why not just "random quote across all enabled packs"? With Bollywood
// (12,799 quotes) and a 25-quote community pack enabled, the small pack would
// win 0.2% of the time; you'd basically never see it. Picking the pack first
// gives each pack an equal share.
//
// We also skip quotes this user saw in their last 50 renames. If that leaves
// nothing (tiny pack), we try again allowing repeats.
const AVOID_LAST_N = 50;

async function pickQuote(userId, maxLength) {
  // Enabled packs that have at least one quote short enough.
  // A pack must be approved, OR belong to this user (so authors can try
  // their own draft pack on their own activities before submitting it).
  const { rows: packs } = await db.query(
    `SELECT p.id
       FROM user_packs up
       JOIN packs p ON p.id = up.pack_id
      WHERE up.user_id = $1
        AND (p.status = 'approved' OR p.created_by = $1)
        AND EXISTS (SELECT 1 FROM quotes q WHERE q.pack_id = p.id AND length(q.text) <= $2)`,
    [userId, maxLength]
  );
  if (packs.length === 0) return null;

  const packId = packs[Math.floor(Math.random() * packs.length)].id;   // stage (a)

  for (const avoidRecent of [true, false]) {
    // Stage (b). "NOT EXISTS (...)" = "this quote is not among the recent
    // ones". (We avoid "NOT IN (subquery)": if the subquery contains a NULL,
    // and quote_id can be NULL, NOT IN matches NOTHING. A classic SQL trap.)
    const { rows } = await db.query(
      `SELECT q.id, q.text, q.source, q.attribution, q.year,
              p.name AS pack_name, p.activity_description
         FROM quotes q
         JOIN packs p ON p.id = q.pack_id
        WHERE q.pack_id = $1
          AND length(q.text) <= $2
          AND ($4 = false OR NOT EXISTS (
                SELECT 1 FROM (
                  SELECT quote_id FROM rename_log
                   WHERE user_id = $3 ORDER BY created_at DESC LIMIT ${AVOID_LAST_N}
                ) recent
                WHERE recent.quote_id = q.id))
        ORDER BY random()
        LIMIT 1`,
      [packId, maxLength, userId, avoidRecent]
    );
    if (rows[0]) return rows[0];
  }
  return null;
}

// ---------------------------------------------------------------------
// 3. Building the description
// ---------------------------------------------------------------------
// The block Bandook adds looks like:
//     — Mogambo, Mr. India (1987)
//     Activity name auto-generated by Bandook — ...
// "{link}" anywhere in the description text becomes the site's address
// (SITE_URL), e.g. "Now accepting beta testers: {link}".
function buildDescriptionBlock(quote, descriptionText) {
  const who = [quote.attribution, quote.source].filter(Boolean).join(', ');
  const credit = who ? `— ${who}${quote.year ? ` (${quote.year})` : ''}` : '';
  const text = (descriptionText || '').replaceAll('{link}', config.SITE_URL);
  return [credit, text].filter(Boolean).join('\n');
}

// Which text goes under the credit line, given the user's settings.
function descriptionTextFor(settings, quote) {
  if (settings.description_mode === 'credit') return '';
  return settings.custom_description ?? quote.activity_description;
}

// v1 wrote blocks like "— Movie (Year)\nActivity name auto-generated by
// BandookDotCom - ...". Recognise those too, so re-renaming a v1 activity
// doesn't stack an old block on top of a new one.
const V1_BLOCK = /(^|\n)— [^\n]*\nActivity name auto-generated by BandookDotCom[^\n]*\s*$/;

// Keep whatever the athlete wrote; swap out only Bandook's previous block.
function mergeDescription(existing, previousBlock, newBlock) {
  let base = (existing || '').trimEnd();
  if (previousBlock && base.endsWith(previousBlock)) {
    base = base.slice(0, -previousBlock.length).trimEnd();
  } else {
    base = base.replace(V1_BLOCK, '').trimEnd();
  }
  return base ? `${base}\n\n${newBlock}` : newBlock;
}

// ---------------------------------------------------------------------
// 4. Renaming one activity
// ---------------------------------------------------------------------
// Options for automatic renames:
//   onlyIfDefault  : skip activities that already have a custom title
//   onlyCategories : skip activity types the user didn't choose (e.g. only
//                    ['run']); undefined = any type
async function renameActivity(userId, activityId, trigger, { onlyIfDefault = false, onlyCategories } = {}) {
  const token = await getAccessToken(userId);

  // Fetch the activity first: we need its current name and description.
  // The list endpoint doesn't include descriptions; the detail one does.
  const activity = await strava.api(token, 'GET', `/activities/${activityId}`);

  // This check also makes webhooks safe to repeat: Strava retries events,
  // but after the first rename the name is no longer a default, so a
  // duplicate event does nothing.
  if (onlyIfDefault && !isDefaultName(activity.name)) {
    return { renamed: false, activityId, reason: `already has a custom name ("${activity.name}")` };
  }
  if (onlyCategories && !onlyCategories.includes(categoryOf(activity))) {
    return { renamed: false, activityId, reason: `${activity.sport_type} isn't one of the activity types chosen for auto-rename` };
  }

  const { rows: [settings] } = await db.query(
    'SELECT custom_description, max_title_length, description_mode FROM user_settings WHERE user_id = $1',
    [userId]
  );
  const quote = await pickQuote(userId, settings.max_title_length);
  if (!quote) {
    throw new HttpError(409, 'No quotes available. Enable a pack in Settings, or raise the maximum title length.', 'NO_QUOTES');
  }

  const { rows: [previous] } = await db.query(
    `SELECT description_block FROM rename_log
      WHERE user_id = $1 AND strava_activity_id = $2 AND description_block IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
    [userId, activityId]
  );

  // description_mode: 'full' = credit + text, 'credit' = credit line only,
  // 'none' = leave the description exactly as it is.
  let block = null;
  const body = { name: quote.text };
  if (settings.description_mode !== 'none') {
    block = buildDescriptionBlock(quote, descriptionTextFor(settings, quote));
    body.description = mergeDescription(activity.description, previous?.description_block, block);
  }

  await strava.api(token, 'PUT', `/activities/${activityId}`, { body });

  await db.query(
    `INSERT INTO rename_log (user_id, strava_activity_id, old_name, new_name, quote_id, trigger, description_block)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, activityId, activity.name, quote.text, quote.id, trigger, block]
  );
  console.log(`[RENAME] user ${userId} activity ${activityId} (${trigger}): "${activity.name}" -> "${quote.text}"`);

  return { renamed: true, activityId, oldName: activity.name, newName: quote.text, pack: quote.pack_name };
}

// ---------------------------------------------------------------------
// 5. Sweeps: catch up on activities the webhook missed
// ---------------------------------------------------------------------
// Why needed: Render's free server sleeps when idle and takes ~1 minute to
// wake, but Strava gives a webhook only 2 seconds to answer (3 attempts, then
// it gives up). So some webhooks WILL be missed; a sweep finds those
// activities later and renames them.

// One user: look at activities from the last `sinceHours` hours and rename
// the ones that still have default names.
async function sweepUser(userId, trigger, { sinceHours = 48 } = {}) {
  const { rows: [s] } = await db.query(
    'SELECT auto_rename_categories FROM user_settings WHERE user_id = $1', [userId]
  );
  const categories = s.auto_rename_categories;
  const token = await getAccessToken(userId);
  const after = Math.floor(Date.now() / 1000) - sinceHours * 3600;
  const activities = await strava.api(token, 'GET', '/athlete/activities', { query: { after, per_page: 30 } });

  const results = [];
  for (const a of activities) {           // one at a time: gentle on the rate limit
    // Check name and type from the list first, so skipped activities cost
    // no extra Strava request.
    if (!isDefaultName(a.name) || !categories.includes(categoryOf(a))) continue;
    try {
      results.push(await renameActivity(userId, a.id, trigger, { onlyIfDefault: true, onlyCategories: categories }));
    } catch (err) {
      results.push({ renamed: false, activityId: a.id, reason: err.message });
    }
  }
  return results;
}

// Everyone with auto-rename on. Called by the hourly scheduled job (Step 7).
async function sweepAllUsers() {
  const { rows: users } = await db.query(
    `SELECT u.id FROM users u JOIN user_settings s ON s.user_id = u.id
      WHERE s.auto_rename AND u.strava_refresh_token IS NOT NULL`
  );
  let renamed = 0;
  for (const { id } of users) {
    try {
      const results = await sweepUser(id, 'sweep');
      renamed += results.filter(r => r.renamed).length;
    } catch (err) {
      // One user's problem (e.g. revoked access) must not stop the others.
      console.error(`[SWEEP] user ${id} failed:`, err.message);
    }
  }
  console.log(`[SWEEP] checked ${users.length} users, renamed ${renamed} activities`);
  return { users: users.length, renamed };
}

module.exports = {
  isDefaultName, pickQuote, buildDescriptionBlock, descriptionTextFor, mergeDescription,
  renameActivity, sweepUser, sweepAllUsers,
};
