// =====================================================================
// Database connection — every other file gets the database from here.
// =====================================================================
// "pg" is the standard Node.js library for talking to PostgreSQL.
//
// A Pool keeps a few connections open and lends one out per query, so we
// don't pay the cost of connecting (network handshake + login + TLS) on
// every request. Think of it as a small reusable set of phone lines.
//
// DATABASE_URL looks like:
//   postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=require
// Neon gives you this string on its dashboard. It contains a password, so it
// lives in the .env file (never committed) and not in the code.

require('dotenv').config();
const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Free Neon plans allow a limited number of connections; 5 is plenty for
  // ~20 users because each query finishes in milliseconds.
  max: 5,
});

// Usage elsewhere:
//   const db = require('./db');
//   const { rows } = await db.query('SELECT * FROM packs WHERE slug = $1', ['bollywood']);
//
// The $1, $2 ... placeholders are important: the values are sent separately
// from the SQL text, so a user typing  '; DROP TABLE users; --  into a form
// is treated as plain text, never as SQL ("SQL injection" protection).
// Never build SQL by gluing strings together with user input.
module.exports = pool;
