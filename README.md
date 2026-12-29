# Bandook v2 — backend

Renames your Strava activities with quotes from themed packs (Bollywood first,
with more to come and community packs on top).

This is a rewrite of v1 ([bandook-backend](https://github.com/vibhu1994/bandook-backend))
with multi-user support. It's built step by step, and each step has a doc
explaining what was built and why:

| Step | Doc | Status |
|---|---|---|
| 1. Database | [docs/01-database.md](docs/01-database.md) | ✅ |
| 2. Strava login & per-user tokens | — | next |
| 3. Packs, settings & renaming | — | |
| 4. Community packs & admin review | — | |
| 5–6. Frontend (separate repo) | — | |
| 7. Deploy (Render + Neon) | — | |

## Quick start

```bash
npm install
cp .env.example .env        # then paste your Neon DATABASE_URL into .env
npm run db:setup            # create tables + load packs
npm run db:check            # confirm it worked
```

## Layout

```
db/
  schema.sql              table definitions (heavily commented)
  seed/packs.json         official packs
  seed/quotes/*.json      quotes per pack
scripts/
  db-setup.js             creates tables, loads seed data
  db-check.js             sanity check
  convert-v1-dialogues.js one-off v1 -> v2 quote conversion
src/
  db.js                   shared database connection
docs/                     step-by-step explanations
```
