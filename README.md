# Bandook v2 — backend

Renames your Strava activities with quotes from themed packs (Bollywood first,
with more to come and community packs on top).

This is a rewrite of v1 ([bandook-backend](https://github.com/vibhu1994/bandook-backend))
with multi-user support. It's built step by step, and each step has a doc
explaining what was built and why:

| Step | Doc | Status |
|---|---|---|
| 1. Database | [docs/01-database.md](docs/01-database.md) | ✅ |
| 2. Strava login & per-user tokens | [docs/02-login.md](docs/02-login.md) | ✅ |
| 3. Packs, settings & renaming | [docs/03-renaming.md](docs/03-renaming.md) | ✅ |
| 4. Community packs & admin review | [docs/04-community-packs.md](docs/04-community-packs.md) | ✅ |
| 5–6. Frontend | [bandook-v2-frontend](https://github.com/vibhu1994/bandook-v2-frontend) | ✅ |
| Safety fixes | [docs/06-safety.md](docs/06-safety.md) | ✅ |
| 7. Deploy (Render + Neon) | [docs/07-deploy.md](docs/07-deploy.md) | in progress |

## Quick start

```bash
npm install
cp .env.example .env        # then paste your Neon DATABASE_URL into .env
npm run db:setup            # create tables + load packs
npm run db:check            # confirm it worked
npm run secrets             # paste the two lines into .env
npm run dev                 # start the server (restarts on file changes)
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
  webhook.js              view/create/delete the Strava webhook subscription
  generate-secrets.js     random secrets for .env
  convert-v1-dialogues.js one-off v1 -> v2 quote conversion
src/
  server.js               entry point: wires routes together
  config.js               all settings, read from .env
  db.js                   shared database connection
  auth.js                 session tokens + requireAuth/requireAdmin
  tokens.js               per-user Strava tokens (load/refresh)
  strava.js               all calls to Strava
  crypto.js               token encryption
  users.js                create/update user at login
  renamer.js              picks quotes, renames activities, sweeps
  packs.js                community pack rules + status state machine
  validate.js             cleaning/checking user input
  rateLimit.js            per-user / per-IP request limits
  migrate.js              applies schema.sql at startup
  routes/                 HTTP endpoints
public/dev.html           temporary test page
docs/                     step-by-step explanations
```
