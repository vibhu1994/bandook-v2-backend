// =====================================================================
// Creating / updating a user when they log in with Strava.
// =====================================================================

const db = require('./db');
const { saveTokens } = require('./tokens');
const { ADMIN_STRAVA_ATHLETE_ID } = require('./config');

// Called after a successful Strava login. Given Strava's response
// ({ athlete, access_token, refresh_token, expires_at }), make sure a
// Bandook user exists and is up to date. Returns { userId, isNew }.
//
// Everything runs in ONE transaction, so we never end up with a user who has
// no settings row, or settings without a user.
async function upsertFromStrava(stravaResponse) {
  const { athlete } = stravaResponse;
  const displayName = [athlete.firstname, athlete.lastname].filter(Boolean).join(' ') || `Athlete ${athlete.id}`;
  const isAdmin = ADMIN_STRAVA_ATHLETE_ID !== null && Number(athlete.id) === ADMIN_STRAVA_ATHLETE_ID;

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Insert the user, or update them if this Strava id already exists.
    // "xmax = 0" is a Postgres trick to tell whether the row was freshly
    // inserted (true) or updated (false): it lets us do one-time setup for
    // brand-new users only.
    const { rows } = await client.query(
      `INSERT INTO users (strava_athlete_id, display_name, profile_photo_url, is_admin, last_login_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (strava_athlete_id) DO UPDATE SET
         display_name      = EXCLUDED.display_name,
         profile_photo_url = EXCLUDED.profile_photo_url,
         is_admin          = EXCLUDED.is_admin,
         last_login_at     = now()
       RETURNING id, (xmax = 0) AS is_new`,
      [athlete.id, displayName, athlete.profile || athlete.profile_medium || null, isAdmin]
    );
    const { id: userId, is_new: isNew } = rows[0];

    await saveTokens(userId, stravaResponse, client);

    if (isNew) {
      // Default settings row (all columns take their DEFAULT values)...
      await client.query(`INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);
      // ...and switch on the Bollywood pack so renaming works out of the box.
      await client.query(
        `INSERT INTO user_packs (user_id, pack_id)
         SELECT $1, id FROM packs WHERE slug = 'bollywood'
         ON CONFLICT DO NOTHING`,
        [userId]
      );
    }

    await client.query('COMMIT');
    console.log(`[USER] ${isNew ? 'new user' : 'login'}: ${displayName} (user ${userId}, athlete ${athlete.id})${isAdmin ? ' [admin]' : ''}`);
    return { userId, isNew };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Delete a user and everything about them:
//   * user_settings, user_packs, rename_log -> removed automatically
//     (ON DELETE CASCADE in schema.sql)
//   * their unpublished packs (draft/pending/rejected) -> deleted here
//   * their PUBLISHED packs stay in the store for others, but lose the
//     author link (ON DELETE SET NULL) and show "by a former user"
async function deleteUser(userId) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM packs WHERE created_by = $1 AND status <> 'approved'`, [userId]);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
    console.log(`[USER] deleted user ${userId} and their data`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { upsertFromStrava, deleteUser };
