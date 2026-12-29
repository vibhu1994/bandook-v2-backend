// =====================================================================
// Sanity check: is the database set up correctly?
// =====================================================================
// Usage: npm run db:check
//
// Prints what's in each pack and picks a random quote the same way the
// renamer will (Step 3), so you can see the core query working.

const pool = require('../src/db');

async function main() {
  try {
    // LEFT JOIN keeps packs that have zero quotes (the "coming soon" ones);
    // a plain JOIN would silently drop them. COUNT(q.id) counts only real
    // matches, so empty packs show 0. GROUP BY = one output row per pack.
    const { rows: packs } = await pool.query(`
      SELECT p.slug, p.status, p.is_official, COUNT(q.id)::int AS quotes
      FROM packs p
      LEFT JOIN quotes q ON q.pack_id = p.id
      GROUP BY p.id
      ORDER BY p.id
    `);
    console.table(packs);

    // How a rename picks a quote: filter by pack and by length, shuffle,
    // take one. ORDER BY random() scans every matching row — fine for tens of
    // thousands of quotes; it would need a smarter approach at millions.
    const { rows } = await pool.query(`
      SELECT q.text, q.source, q.year, length(q.text) AS chars
      FROM quotes q
      JOIN packs p ON p.id = q.pack_id
      WHERE p.slug = $1 AND length(q.text) <= $2
      ORDER BY random()
      LIMIT 1
    `, ['bollywood', 120]);
    console.log('Random quote (<= 120 chars):', rows[0]);
  } catch (err) {
    console.error('Check failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
