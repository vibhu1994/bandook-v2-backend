// =====================================================================
// Apply db/schema.sql: create missing tables, add missing columns.
// =====================================================================
// Every statement in schema.sql is "IF NOT EXISTS", so this is safe to run
// on every server start. That's what server.js does: a deploy that adds a
// column updates the database by itself, with no manual step on Neon.
// (scripts/db-setup.js runs this too, then loads the seed packs.)

const fs = require('fs');
const path = require('path');
const db = require('./db');

async function applySchema(client = db) {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf-8');
  await client.query(schema);
}

module.exports = { applySchema };
