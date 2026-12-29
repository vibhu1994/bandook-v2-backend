# Step 7 — Going live (Render + Neon)

Two Render services, one Neon database, one free scheduler:

```
  people's browsers ──▶ bandook.onrender.com      (Render static site: the frontend, never sleeps)
                              │ API calls
                              ▼
  Strava webhooks ───▶ bandook-api.onrender.com   (Render web service: the backend, free plan)
                              │
                              ▼
                        Neon Postgres              (same database you used in Codespaces)

  cron-job.org: every 10 min  GET  /health          keeps the backend awake
                every hour    POST /internal/sweep  renames anything a webhook missed
```

Names are first come, first served on onrender.com. If `bandook` is taken,
Render adds a random suffix. Pick something close (`bandook-run`) and use your
real addresses everywhere below.

## 0. Before you start

- **Free hours:** Render gives 750 free hours per workspace per month, enough
  for ONE always-on free web service. v1's backend counts against the same
  allowance, so suspend it once v2 works (step 6).
- **Secrets:** reuse the `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` from your
  codespace `.env`. Production uses the same Neon database, so the Strava
  tokens already stored there were encrypted with that key. A new key would
  make them unreadable, and everyone would have to reconnect.

## 1. Backend: Render web service

Render dashboard → **New → Web Service** → connect GitHub and pick
`bandook-v2-backend`.

| Setting | Value |
|---|---|
| Name | `bandook-api` |
| Region | Singapore (same as Neon) |
| Branch | `main` |
| Build command | `npm install` |
| Start command | `npm start` |
| Instance type | Free |
| Health check path (Advanced) | `/health` |

**Environment variables** (copy values from your codespace `.env`):

```
NODE_ENV=production
DATABASE_URL=...                       # your Neon connection string
STRAVA_CLIENT_ID=170175
STRAVA_CLIENT_SECRET=...
ADMIN_STRAVA_ATHLETE_ID=94975934
JWT_SECRET=...                         # same as in Codespaces
TOKEN_ENCRYPTION_KEY=...               # same as in Codespaces
STRAVA_WEBHOOK_VERIFY_TOKEN=...
INTERNAL_SECRET=...
BACKEND_URL=https://bandook-api.onrender.com
FRONTEND_URL=https://bandook.onrender.com
```

After the deploy finishes, open `https://bandook-api.onrender.com/health`.
You should see `{"ok":true}`.

## 2. Frontend: Render static site

**New → Static Site** → pick `bandook-v2-frontend`.

| Setting | Value |
|---|---|
| Name | `bandook` |
| Branch | `main` |
| Build command | `npm install && npm run build` |
| Publish directory | `dist` |
| Environment variable | `VITE_API_URL=https://bandook-api.onrender.com` |

Then **Redirects/Rewrites → Add rule:** Source `/*`, Destination
`/index.html`, Action **Rewrite**.

Why the rewrite: the site is a single-page app, with one `index.html` and
JavaScript that draws each page. Without the rule, opening
`bandook.onrender.com/packs` directly (or refreshing it) asks Render for a
file called `packs`, which doesn't exist, so you get a 404.

## 3. Strava app settings

strava.com/settings/api → **Authorization Callback Domain** →
`bandook-api.onrender.com`. In production the login goes straight to the
backend, not through the frontend as it did in Codespaces.

## 4. Move the webhook from v1 to v2

A Strava app has only one webhook subscription. In your codespace (with
`.env` filled in):

```bash
npm run webhook -- view                   # shows v1's subscription and its id
npm run webhook -- delete <id>            # v1 stops auto-renaming from here
npm run webhook -- create https://bandook-api.onrender.com/webhook
```

`create` only works while the v2 backend is running, because Strava calls it
immediately to verify. Put the returned `id` into Render as
`STRAVA_WEBHOOK_SUBSCRIPTION_ID`.

## 5. Keep-awake ping and hourly catch-up (cron-job.org, free)

Create a free account at cron-job.org and add two jobs:

1. **Keep awake.** URL `https://bandook-api.onrender.com/health`, every 10
   minutes. The free server sleeps after 15 idle minutes, and a sleeping
   server misses Strava webhooks.
2. **Catch-up sweep.** URL `https://bandook-api.onrender.com/internal/sweep`,
   every hour, request method **POST**, plus a header
   `X-Internal-Secret: <your INTERNAL_SECRET>` (under the job's advanced
   settings).

`/health` never touches the database, so Neon can still sleep between the
hourly sweeps and stays within its free compute.

## 6. Finish

- Open `https://bandook.onrender.com`, click Connect with Strava, and check
  Activities.
- **Admin → Official packs:** set each pack's activity description to the
  beta-tester line, for example
  `Bandook — give your activities the name they need, but maybe not deserve. Now accepting beta testers: {link}`.
  `{link}` becomes your site's address. Also replace the old "Coming soon"
  descriptions on Harry Potter and Dota 2.
- Record a short activity and watch it get renamed within a minute or two.
- Suspend v1's Render services (Settings → Suspend) to free their hours.

## A custom domain later (optional)

Render's free plan includes two custom domains with automatic HTTPS. Buy a
domain from any registrar, add it to the static site in Render, add the DNS
record Render shows, then set `FRONTEND_URL` (and `SITE_URL`) on the
backend to the new address. Every `{link}` in descriptions updates by itself.
