# Step 1 — The database

This is the foundation of v2. Every other feature (logging in, quote packs, the
store, admin review) reads and writes these tables, so it's worth understanding
this step well before moving on.

## Why v1 needs a database

v1 kept everything in files and in memory:

| v1 storage | Problem |
|---|---|
| `tokens.json`: one set of Strava tokens | Only one person can be logged in. Each new login overwrites the previous one. |
| `dialogues.json`: quotes, written to disk when you add one | Render's disk is **ephemeral**: it's wiped on every restart or redeploy, and free services restart often. Quotes you add disappear. |
| `defaultDescription`: a variable in server memory | Shared by everyone, and lost on every restart. |
| `console.log` lines | Gone when the server restarts. |

A database fixes all of these. It's a separate always-on service (Neon) that
stores data safely, survives our server restarting, and lets many users' data
sit side by side.

## Core ideas in programming terms

If you know C++ or Python, here's how the vocabulary maps:

| Database term | Programming analogy |
|---|---|
| **Table** | `std::vector<Struct>` / a list of dicts |
| **Row** | One struct / one dict |
| **Column** | A struct field with a fixed type |
| **Primary key** (`id`) | A unique, permanent id for each row. Never reused, even after deletes. |
| **Foreign key** (`REFERENCES packs(id)`) | A pointer to a row in another table. The database **refuses dangling pointers**: you can't create a quote for pack 999 if pack 999 doesn't exist. |
| **`ON DELETE CASCADE`** | Like an owning pointer: delete the pack and its quotes are deleted with it. |
| **`ON DELETE SET NULL`** | Like a weak pointer: delete the user, and their pack stays but `created_by` becomes NULL. |
| **`UNIQUE`** | Like inserting into a `std::set`: duplicates are rejected. |
| **`CHECK (...)`** | An `assert()` that runs on every insert and update. |
| **Index** | A sorted lookup structure (`std::map`) that makes "find rows where X = …" O(log n) instead of a full scan. |
| **Transaction** (`BEGIN … COMMIT`) | All-or-nothing: if anything fails partway, `ROLLBACK` undoes everything since `BEGIN`. |
| **SQL** | The language for asking the database questions: `SELECT … FROM … WHERE …`. It's declarative: you say *what* you want, not *how* to loop over it. |

## The tables

```mermaid
erDiagram
    users ||--o| user_settings : "has one"
    users ||--o{ user_packs : "enables"
    packs ||--o{ user_packs : "enabled by"
    packs ||--o{ quotes : "contains"
    users |o--o{ packs : "creates"
    users ||--o{ rename_log : "has"
    quotes |o--o{ rename_log : "used in"

    users {
        bigint id PK
        bigint strava_athlete_id UK
        text display_name
        bool is_admin
        text strava_access_token
        text strava_refresh_token
    }
    packs {
        bigint id PK
        text slug UK
        text name
        text activity_description
        text status "draft/pending/approved/rejected"
        bigint created_by FK
    }
    quotes {
        bigint id PK
        bigint pack_id FK
        text text
        text source
        text attribution
        smallint year
    }
    user_settings {
        bigint user_id PK
        bool auto_rename
        text custom_description
        int max_title_length
    }
    user_packs {
        bigint user_id PK
        bigint pack_id PK
    }
    rename_log {
        bigint id PK
        bigint user_id FK
        bigint strava_activity_id
        text new_name
        text trigger "webhook/manual/sweep"
    }
```

(GitHub draws this as a diagram. Lines show which table points at which.)

### `users`: who has logged in
One row per Strava account. `strava_athlete_id` is **unique**, so the same
person can't end up with two accounts. When Strava's webhook says "athlete
94975934 uploaded activity X", we look up that athlete id here to find whose
tokens to use. That lookup is the heart of multi-user support.

The Strava tokens live here too, one set per user, replacing `tokens.json`.

### `packs`: themed collections
Bollywood, Harry Potter, Dota 2, and later community packs. Key columns:
- `slug`: a URL-friendly name like `harry-potter`. A regular expression
  `CHECK` enforces lowercase letters, digits and single hyphens only.
- `activity_description`: the pack author's text that goes into the Strava
  description (feature #3).
- `source_label`: what to call a quote's source in the UI ("Movie", "Book",
  "Hero").
- `status`: the review workflow, `draft → pending → approved / rejected`. The
  database only checks the value is one of those four. The *rules* (for
  example "you need 25 quotes to submit") are enforced in the API in Step 4.

Packs with zero quotes are shown as **"Coming soon"** in the store. That's how
the Harry Potter and Dota 2 placeholders work, so no extra column is needed.

### `quotes`: the lines that become titles
v1's `{dialogue, movie, year}` became `{text, source, attribution, year}` so
any theme fits. A **unique expression index** on `(pack_id, lower(text))`
blocks duplicate quotes within a pack, ignoring upper/lower case.

### `user_settings`: personal preferences
Exactly one row per user (the primary key *is* the user id):
- `auto_rename`: on/off switch for the webhook.
- `custom_description`: overrides the pack's description text if set.
- `max_title_length`: skip quotes longer than this. **4,040 of the 12,799
  Bollywood quotes are over 100 characters** (the longest is 953, a full
  Chak De India speech). That's probably part of why v1's titles felt
  unrelatable. The default is 120, and users can change it.

### `user_packs`: which packs a user has switched on
A **many-to-many link table**: each row is just a (user, pack) pair. One user
can enable many packs, and one pack can be enabled by many users. When renaming,
we pick randomly from all of a user's enabled packs together.

### `rename_log`: history
Every rename is recorded: the old name, the new name, which quote, and *how*
it happened (webhook, manual click, or catch-up sweep). This powers the
dashboard's "recent renames" list and replaces v1's console logs.

## Data cleaning findings (v1 → v2 conversion)

`scripts/convert-v1-dialogues.js` turned v1's file into
`db/seed/quotes/bollywood.json`. Profiling the 12,799 quotes turned up:

- **1 invisible character** (a "byte order mark") at the start of the very
  first quote. Removed.
- **"Delhi-6" had year = 6.** The hyphen in the title confused whatever
  originally extracted the years. Fixed to 2009.
- **137 quotes have no year**, all from hyphenated titles (Dil-E-Nadaan,
  D-Day, …). Left empty; year is optional. You can fill them in by hand in the
  JSON and re-run setup.
- No duplicates, no empty quotes. 1,760 different movies.

## Running it yourself

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env` and paste your Neon connection string.
3. `npm run db:setup` creates the tables and loads the packs (about 12,800
   quotes in a few seconds).
4. `npm run db:check` prints the packs and a random quote.

Running setup again is safe: it adds only what's missing. `--reset` wipes
everything first, so only use it while experimenting.

## Things you might want to change later

- **Default title length**: `max_title_length DEFAULT 120` in `schema.sql`.
- **Pack names and descriptions**: `db/seed/packs.json`, then re-run setup.
- **Adding quotes to an official pack**: add lines to its JSON file and re-run
  setup. Existing quotes are skipped automatically.
- **Changing a table after launch**: `CREATE TABLE IF NOT EXISTS` won't modify
  a table that already exists. Once real users have data, we'll write small
  "migration" files (`ALTER TABLE …`) instead of editing `schema.sql`
  directly. We'll set that up when it first comes up.
