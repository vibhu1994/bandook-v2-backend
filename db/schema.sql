-- =====================================================================
-- Bandook v2 — database schema
-- =====================================================================
-- Read docs/01-database.md first; it explains every idea used here.
--
-- Quick mental model if you know C++/Python:
--   * A TABLE is like std::vector<struct> / a list of dicts.
--   * A COLUMN is a struct field, with a fixed type.
--   * A PRIMARY KEY is a unique id for each row (like an index into the vector,
--     except it never changes and is never reused).
--   * A FOREIGN KEY ("REFERENCES other_table(id)") is a pointer to a row in
--     another table. The database refuses to create dangling pointers.
--   * A CHECK is an assert() that runs on every insert/update.
--   * An INDEX is a sorted lookup structure (think std::map) that makes
--     "find rows where X = ..." fast instead of scanning everything.
--
-- This file is safe to run more than once: every statement uses
-- "IF NOT EXISTS", so existing tables and data are left alone.
-- =====================================================================


-- ---------------------------------------------------------------------
-- users: one row per person who has logged in with Strava.
-- ---------------------------------------------------------------------
-- v1 had no such table: it kept ONE set of tokens in tokens.json, which is
-- exactly why it could only serve one person.
CREATE TABLE IF NOT EXISTS users (
    -- Our own internal id. "GENERATED ALWAYS AS IDENTITY" = auto-increment:
    -- the database hands out 1, 2, 3, ... and we never set it ourselves.
    id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- Strava's id for this athlete. UNIQUE means no two rows can share it,
    -- so the same Strava account can never create two Bandook users.
    -- Webhook events from Strava carry this number (owner_id), and we use it
    -- to find which user an activity belongs to.
    strava_athlete_id       BIGINT NOT NULL UNIQUE,

    display_name            TEXT NOT NULL,      -- e.g. "Vibhu Gupta"
    profile_photo_url       TEXT,               -- Strava avatar URL (may be NULL)

    -- Admins can approve/reject community packs. Set automatically at login
    -- for the athlete id in the ADMIN_STRAVA_ATHLETE_ID environment variable.
    is_admin                BOOLEAN NOT NULL DEFAULT FALSE,

    -- Strava OAuth tokens for THIS user (replaces v1's tokens.json).
    --   access_token  : short-lived key (~6 hours) used on every Strava call
    --   refresh_token : long-lived key used to get a new access token
    --   expires_at    : when the access token stops working
    -- They are NULL if the user has disconnected Bandook from Strava.
    strava_access_token     TEXT,
    strava_refresh_token    TEXT,
    strava_token_expires_at TIMESTAMPTZ,

    -- TIMESTAMPTZ = date + time + timezone. now() = "the moment of insert".
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at           TIMESTAMPTZ
);


-- ---------------------------------------------------------------------
-- packs: a themed collection of quotes ("Bollywood", "Harry Potter", ...)
-- ---------------------------------------------------------------------
-- Official packs (created by the seed script) and community packs (submitted
-- by users) live in the same table; is_official and created_by tell them apart.
CREATE TABLE IF NOT EXISTS packs (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- Short URL-friendly name, e.g. "bollywood" -> /packs/bollywood.
    -- The CHECK uses a regular expression: only lowercase letters, digits, '-'.
    slug                 TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),

    name                 TEXT NOT NULL,      -- "Bollywood Classics"
    description          TEXT,               -- blurb shown on the store page

    -- Text added to the Strava activity description under the quote's source
    -- (feature #3 — each pack author writes their own). A user can still
    -- override this with their own text in user_settings.
    activity_description TEXT,

    -- What the "source" of a quote is called in this pack, for UI labels:
    -- "Movie" for Bollywood, "Book" for Harry Potter, "Hero" for Dota 2.
    source_label         TEXT NOT NULL DEFAULT 'Source',

    -- Who made it. ON DELETE SET NULL: if that user is ever deleted, the pack
    -- survives and just loses its author link (instead of being deleted).
    created_by           BIGINT REFERENCES users(id) ON DELETE SET NULL,
    is_official          BOOLEAN NOT NULL DEFAULT FALSE,

    -- Review workflow (feature #3). The allowed transitions are enforced in
    -- the API code (Step 4); the database only guarantees the value is valid:
    --   draft    -> author is still editing, only they can see it
    --   pending  -> submitted (needs >= 25 quotes), waiting for admin
    --   approved -> visible to everyone in the store
    --   rejected -> admin said no; review_note says why; author can fix + resubmit
    status               TEXT NOT NULL DEFAULT 'draft'
                         CHECK (status IN ('draft', 'pending', 'approved', 'rejected')),
    review_note          TEXT,
    submitted_at         TIMESTAMPTZ,
    reviewed_at          TIMESTAMPTZ,
    reviewed_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,

    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The store page asks "give me all approved packs" constantly; this index
-- makes that a direct lookup instead of a scan.
CREATE INDEX IF NOT EXISTS packs_status_idx ON packs (status);


-- ---------------------------------------------------------------------
-- quotes: the actual lines that become activity names.
-- ---------------------------------------------------------------------
-- v1 stored {dialogue, movie, year}. v2 generalises that so other themes fit:
--   Bollywood   : text="Mogambo khush hua", source="Mr. India", attribution="Mogambo", year=1987
--   Harry Potter: text="...", source="Prisoner of Azkaban", attribution="Dumbledore"
--   Dota 2      : text="...", source="Pudge", attribution=NULL
CREATE TABLE IF NOT EXISTS quotes (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- Which pack this quote belongs to. ON DELETE CASCADE: delete a pack and
    -- all its quotes are deleted with it (no orphan quotes left behind).
    pack_id     BIGINT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,

    text        TEXT NOT NULL CHECK (length(btrim(text)) > 0),  -- no empty quotes
    source      TEXT,                     -- movie / book / hero
    attribution TEXT,                     -- character or speaker (optional)
    year        SMALLINT CHECK (year BETWEEN 1850 AND 2100),     -- optional

    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No duplicate quotes inside the same pack, ignoring upper/lower case.
-- This is an "expression index": it indexes lower(text), not text itself,
-- so "Mogambo khush hua" and "MOGAMBO KHUSH HUA" count as the same quote.
-- (The same quote may still appear in two DIFFERENT packs.)
CREATE UNIQUE INDEX IF NOT EXISTS quotes_pack_text_uniq ON quotes (pack_id, lower(text));


-- ---------------------------------------------------------------------
-- user_settings: one row per user with their personal choices.
-- ---------------------------------------------------------------------
-- Kept separate from users so "who you are" (users) and "how you like
-- Bandook to behave" (settings) don't get tangled together.
CREATE TABLE IF NOT EXISTS user_settings (
    -- The primary key IS the user id: exactly one settings row per user.
    user_id            BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

    -- Rename new activities automatically when Strava tells us about them.
    auto_rename        BOOLEAN NOT NULL DEFAULT TRUE,

    -- If set, used instead of the pack's activity_description.
    -- (v1 had ONE global description in server memory, shared by everyone
    -- and lost on every restart.)
    custom_description TEXT,

    -- Skip quotes longer than this many characters. 4,040 of the 12,799
    -- Bollywood quotes are over 100 characters and one is 953, which makes for
    -- unreadable activity titles. Users can raise or lower it.
    max_title_length   INTEGER NOT NULL DEFAULT 120 CHECK (max_title_length BETWEEN 20 AND 1000),

    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);


-- ---------------------------------------------------------------------
-- user_packs: which packs each user has switched on.
-- ---------------------------------------------------------------------
-- This is a "many-to-many" link table: one user can enable many packs, and one
-- pack can be enabled by many users. Each row is just a (user, pack) pair.
-- When renaming, we pick a random quote from ALL of the user's enabled packs.
CREATE TABLE IF NOT EXISTS user_packs (
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_id    BIGINT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
    enabled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- A composite primary key: the PAIR must be unique, so a user can't
    -- enable the same pack twice.
    PRIMARY KEY (user_id, pack_id)
);


-- ---------------------------------------------------------------------
-- rename_log: history of every rename Bandook performed.
-- ---------------------------------------------------------------------
-- Powers the "recent renames" list on the dashboard, and helps debugging
-- (replaces v1's console logs, which vanished on every Render restart).
CREATE TABLE IF NOT EXISTS rename_log (
    id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id            BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    strava_activity_id BIGINT NOT NULL,
    old_name           TEXT,
    new_name           TEXT NOT NULL,
    -- If the quote is later deleted, keep the log row but drop the link.
    quote_id           BIGINT REFERENCES quotes(id) ON DELETE SET NULL,
    -- How the rename happened:
    --   webhook = Strava told us about a new activity
    --   manual  = user clicked "Rename" on the dashboard
    --   sweep   = catch-up job found an activity the webhook missed
    trigger            TEXT NOT NULL CHECK (trigger IN ('webhook', 'manual', 'sweep')),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Show this user's latest renames" -> look up by user, newest first.
CREATE INDEX IF NOT EXISTS rename_log_user_time_idx ON rename_log (user_id, created_at DESC);


-- =====================================================================
-- Changes added after the first version of this file
-- =====================================================================
-- "CREATE TABLE IF NOT EXISTS" never changes a table that already exists, so
-- new columns are added here with "ADD COLUMN IF NOT EXISTS". That's safe to
-- run any number of times: on a fresh database or on one that already has
-- users. This is the simplest form of a "migration".

-- Step 3: remember the exact text block Bandook added to each activity's
-- description, so a later re-rename can swap out ONLY that block and keep
-- whatever the athlete wrote themselves. (v1 overwrote the whole description.)
ALTER TABLE rename_log ADD COLUMN IF NOT EXISTS description_block TEXT;

-- Safety fixes: how much of the activity description Bandook writes.
--   full   = quote credit + description text (pack's or the user's own)
--   credit = only the quote credit line, e.g. "— Sholay (1975)"
--   none   = don't touch the description at all, only the title
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS description_mode TEXT NOT NULL DEFAULT 'full'
    CHECK (description_mode IN ('full', 'credit', 'none'));

-- Which kinds of activity get renamed AUTOMATICALLY (webhook, sweeps).
-- Groups are defined in src/sports.js. Default: all of them. Manual
-- "Rename" on a single activity ignores this.
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS auto_rename_categories TEXT[] NOT NULL
    DEFAULT ARRAY['run', 'ride', 'walk', 'swim', 'workout', 'other']
    CHECK (auto_rename_categories <@ ARRAY['run', 'ride', 'walk', 'swim', 'workout', 'other']);

-- Allow years back to 1850 (older books, early films). Changing the CREATE
-- TABLE line above only affects brand-new databases, so existing ones get
-- the rule swapped here: drop the old check, add the new one. Safe to repeat;
-- re-checking ~13,000 rows at startup takes milliseconds.
ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_year_check;
ALTER TABLE quotes ADD CONSTRAINT quotes_year_check CHECK (year BETWEEN 1850 AND 2100);
