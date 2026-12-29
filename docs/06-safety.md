# Safety fixes (before inviting beta testers)

A review of "is this safe for other people's data?" led to four changes.

## 1. Ask Strava for less: `activity:read` instead of `activity:read_all`

`activity:read_all` would let Bandook see "Only You" activities and the
hidden parts of routes inside privacy zones, which can reveal where someone
lives. Bandook never needs either. `src/strava.js` now asks for
`activity:read` + `activity:write`.

- **Trade-off:** "Only You" activities can't be renamed. A webhook for one
  gets a 404, which is logged and skipped.
- People who logged in before this change keep the wider permission until
  they reconnect. The scope check accepts either, so nobody is locked out.

## 2. Rate limits, `src/rateLimit.js`

All users share one Strava request budget per app, so limits stop one
person, or a fake-event flood, from using it all:

| What | Limit |
|---|---|
| Activities list | 30 per user per 10 min |
| Rename one activity | 20 per user per 10 min |
| Rename all defaults (sweep button) | 3 per user per hour |
| Title preview | 60 per user per minute |
| Login | 20 per IP address per 10 min |
| Webhook: same activity | once per 10 min (duplicates and retries ignored) |
| Webhook: per athlete | 10 activity events per hour |
| Webhook: whole app | 60 renames per 15 min |

The algorithm is a fixed-window counter in memory: each key ("rename:user:7")
has a count and a reset time. Webhook events over the limits are skipped
rather than queued, and the hourly sweep renames genuine activities later.

Webhooks matter most here: Strava doesn't sign them, and athlete ids are
public, so anyone can POST fake events. Fake events can never *read* data
(Bandook fetches the activity with the real user's token, and another
person's activity returns 404). Without limits, though, they could waste the
budget.

## 3. Delete my account, `DELETE /api/me`

Deleting an account removes the user, their settings, enabled packs, rename
history and unpublished packs. Published packs stay in the store without the
author's name (`ON DELETE SET NULL`). Strava access is revoked first.

Removing Bandook in Strava's own settings sends an `athlete` webhook with
`authorized: "false"`. That now deletes the account the same way. Before,
it only cleared the tokens.

## 4. Users choose what goes into their descriptions

`user_settings.description_mode`:
- `full` (default): quote credit plus the pack's note, or the user's own text
- `credit`: only "— Sholay (1975)"
- `none`: the description isn't touched; only the title changes

This matters because the default pack text includes the beta-tester link,
which would otherwise appear on every user's public activities without a way
to turn it off.

## Also: the database updates itself at startup

`src/migrate.js` runs `schema.sql` when the server starts. Every statement
there is `IF NOT EXISTS`, so it's safe every time. A deploy that adds a
column (like `description_mode`) no longer needs a manual `db:setup` against
Neon.

## What these fixes don't change

Whoever controls the Render settings and the Neon database can decrypt the
stored Strava tokens and act as any connected user. That's true of every app
like this. Protect the Render, Neon and GitHub accounts with two-factor
authentication, and never commit `.env`.
