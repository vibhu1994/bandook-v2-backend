// =====================================================================
// Create the tables and load the official packs.
// =====================================================================
// Usage:
//   npm run db:setup           -> create missing tables, add/refresh official packs
//   npm run db:setup -- --reset -> DELETE EVERYTHING first, then set up (local dev only!)
//
// Safe to run many times: tables are created only if missing, packs are
// matched by slug and updated, and quotes already present are skipped.

const fs = require('fs');
const path = require('path');
const pool = require('../src/db');

const SEED_DIR = path.join(__dirname, '..', 'db', 'seed');

async function main() {
  const reset = process.argv.includes('--reset');

  // Borrow ONE connection from the pool for the whole script, because a
  // transaction (below) must run on a single connection.
  const client = await pool.connect();
  try {
    if (reset) {
      console.log('[setup] --reset: dropping all tables');
      // Order doesn't matter thanks to CASCADE, which also drops anything
      // that points at these tables.
      await client.query(`
        DROP TABLE IF EXISTS rename_log, user_packs, user_settings, quotes, packs, users CASCADE
      `);
    }

    // 1. Create tables. The whole schema.sql file is sent as one string;
    //    Postgres runs the statements one after another.
    const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf-8');
    await client.query(schema);
    console.log('[setup] schema applied');

    // 2. Load official packs inside a TRANSACTION.
    //    BEGIN ... COMMIT means "all of this happens, or none of it does".
    //    If the script crashes halfway through 12,799 quotes, ROLLBACK undoes
    //    the partial work, so the database is never left half-loaded.
    const packs = JSON.parse(fs.readFileSync(path.join(SEED_DIR, 'packs.json'), 'utf-8'));
    await client.query('BEGIN');

    for (const p of packs) {
      // "Upsert" = insert, or update if a pack with this slug already exists.
      // ON CONFLICT (slug) works because slug has a UNIQUE constraint.
      // RETURNING id hands back the pack's id so we can attach quotes to it.
      const { rows } = await client.query(
        `INSERT INTO packs (slug, name, description, activity_description, source_label,
                            is_official, status)
         VALUES ($1, $2, $3, $4, $5, TRUE, 'approved')
         ON CONFLICT (slug) DO UPDATE SET
           name                 = EXCLUDED.name,
           description          = EXCLUDED.description,
           activity_description = EXCLUDED.activity_description,
           source_label         = EXCLUDED.source_label,
           updated_at           = now()
         RETURNING id`,
        [p.slug, p.name, p.description, p.activity_description, p.source_label]
      );
      const packId = rows[0].id;

      if (!p.quotes_file) {
        console.log(`[setup] pack "${p.slug}" (id ${packId}): no quotes yet, shown as "coming soon"`);
        continue;
      }

      const quotes = JSON.parse(fs.readFileSync(path.join(SEED_DIR, p.quotes_file), 'utf-8'));

      // Bulk insert: instead of 12,799 separate INSERT round-trips over the
      // network, send four parallel arrays and let unnest() turn them into
      // rows on the database side — like zip(texts, sources, ...) in Python.
      // ON CONFLICT ... DO NOTHING skips quotes that already exist (matched by
      // the unique index on pack_id + lower(text)), which makes re-runs safe.
      const result = await client.query(
        `INSERT INTO quotes (pack_id, text, source, attribution, year)
         SELECT $1, t.text, t.source, t.attribution, t.year
         FROM unnest($2::text[], $3::text[], $4::text[], $5::smallint[])
              AS t(text, source, attribution, year)
         ON CONFLICT (pack_id, lower(text)) DO NOTHING`,
        [
          packId,
          quotes.map(q => q.text),
          quotes.map(q => q.source ?? null),
          quotes.map(q => q.attribution ?? null),
          quotes.map(q => q.year ?? null),
        ]
      );
      console.log(`[setup] pack "${p.slug}" (id ${packId}): ${result.rowCount} new quotes of ${quotes.length} in file`);
    }

    await client.query('COMMIT');
    console.log('[setup] done');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[setup] FAILED, nothing from the pack load was saved:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();   // give the connection back to the pool
    await pool.end();   // close the pool so the script can exit
  }
}

main();
