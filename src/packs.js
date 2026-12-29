// =====================================================================
// Community packs: the rules (who may do what, and when).
// =====================================================================
// Routes in routes/my-packs.js (authors) and routes/admin.js (admins) are
// thin wrappers around the functions here, so all the rules sit in one file.

const crypto = require('crypto');
const db = require('./db');
const { HttpError } = require('./errors');
const { textField, cleanMultiline, optionalYear, slugify } = require('./validate');

// ---- Limits (change freely) ----
const LIMITS = {
  MIN_QUOTES_TO_SUBMIT: 25,      // feature requirement
  MAX_QUOTES_PER_PACK: 1000,
  MAX_QUOTES_PER_REQUEST: 500,   // one paste/upload
  MAX_OPEN_PACKS_PER_USER: 10,   // drafts + pending + rejected, against spam
  QUOTE_MAX_CHARS: 300,
};

// ---------------------------------------------------------------------
// The status "state machine"
// ---------------------------------------------------------------------
// Each action: which statuses it may start from, where it goes, who may do
// it. Adding a new action = adding one line here.
const TRANSITIONS = {
  submit:    { from: ['draft', 'rejected'], to: 'pending',  who: 'author' },
  withdraw:  { from: ['pending'],           to: 'draft',    who: 'author' },
  approve:   { from: ['pending'],           to: 'approved', who: 'admin'  },
  reject:    { from: ['pending'],           to: 'rejected', who: 'admin'  },
  unpublish: { from: ['approved'],          to: 'rejected', who: 'admin'  },
};

// Authors may edit a pack (name, quotes) only in these statuses. Pending is
// locked so the admin reviews exactly what was submitted; approved is locked
// so a pack can't be changed after review without going through review again.
const EDITABLE = ['draft', 'rejected'];

// Load a pack for an author or admin; 404 if it doesn't exist or isn't theirs.
async function loadPackForEditor(packId, user) {
  if (!/^\d+$/.test(String(packId))) throw new HttpError(404, 'Pack not found');
  const { rows: [pack] } = await db.query(
    `SELECT p.*, u.display_name AS created_by_name,
            (SELECT COUNT(*) FROM quotes q WHERE q.pack_id = p.id)::int AS quote_count
       FROM packs p LEFT JOIN users u ON u.id = p.created_by
      WHERE p.id = $1`,
    [packId]
  );
  const isAuthor = pack && String(pack.created_by) === String(user.id);
  if (!pack || !(isAuthor || user.is_admin)) throw new HttpError(404, 'Pack not found');
  return { ...pack, isAuthor };
}

function assertEditable(pack) {
  if (pack.is_official) throw new HttpError(403, 'Official packs are managed through the seed files');
  if (!pack.isAuthor) throw new HttpError(403, 'Only the author can edit this pack');
  if (!EDITABLE.includes(pack.status)) {
    throw new HttpError(409, pack.status === 'pending'
      ? 'This pack is waiting for review. Withdraw it first to make changes.'
      : 'Approved packs can no longer be edited.');
  }
}

// Official packs (Bollywood, Harry Potter, Dota 2) have no author: only an
// admin may change them, in any status.
function assertAdminCanEditOfficial(pack, user) {
  if (!user.is_admin) throw new HttpError(403, 'Admins only');
  if (!pack.is_official) {
    throw new HttpError(403, "Community packs are edited by their author; use reject/unpublish to request changes");
  }
}

// Validate pack details coming from a form.
function parsePackFields(body) {
  return {
    name: textField(body.name, 'Pack name', { min: 3, max: 60 }),
    description: textField(body.description, 'Description', { max: 300 }) || null,
    activity_description: (() => {
      const t = cleanMultiline(body.activity_description);
      if (t.length > 500) throw new HttpError(400, 'Activity description can be at most 500 characters');
      return t || null;
    })(),
    source_label: textField(body.source_label || 'Source', 'Source label', { min: 1, max: 20 }),
  };
}

// Find a free slug: "harry-potter", then "harry-potter-2", "-3", ...
async function uniqueSlug(name) {
  const base = slugify(name) || `pack-${crypto.randomBytes(3).toString('hex')}`;
  const { rows } = await db.query(
    `SELECT slug FROM packs WHERE slug = $1 OR slug LIKE $1 || '-%'`, [base]
  );
  const taken = new Set(rows.map(r => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

async function createPack(user, body) {
  const fields = parsePackFields(body);

  const { rows: [{ open }] } = await db.query(
    `SELECT COUNT(*)::int AS open FROM packs
      WHERE created_by = $1 AND status IN ('draft', 'pending', 'rejected')`,
    [user.id]
  );
  if (open >= LIMITS.MAX_OPEN_PACKS_PER_USER) {
    throw new HttpError(409, `You can have at most ${LIMITS.MAX_OPEN_PACKS_PER_USER} unpublished packs at a time`);
  }

  const { rows: [pack] } = await db.query(
    `INSERT INTO packs (slug, name, description, activity_description, source_label, created_by, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'draft')
     RETURNING *`,
    [await uniqueSlug(fields.name), fields.name, fields.description,
     fields.activity_description, fields.source_label, user.id]
  );
  return pack;
}

async function updatePack(pack, body) {
  assertEditable(pack);
  const f = parsePackFields({ ...pack, ...body });   // unspecified fields keep old values
  const { rows: [updated] } = await db.query(
    `UPDATE packs SET name = $2, description = $3, activity_description = $4,
                      source_label = $5, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [pack.id, f.name, f.description, f.activity_description, f.source_label]
  );
  return updated;
}

async function deletePack(pack) {
  assertEditable(pack);
  await db.query('DELETE FROM packs WHERE id = $1', [pack.id]);   // quotes go too (CASCADE)
}

// Add many quotes at once. Duplicates (same text, any case) are skipped, not
// errors, so pasting a list twice is harmless.
async function addQuotes(pack, quotes) {
  assertEditable(pack);
  return insertQuotes(pack, quotes, { maxTotal: LIMITS.MAX_QUOTES_PER_PACK });
}

// Admin adding quotes to an official pack (e.g. from a CSV upload). No
// per-pack cap: Bollywood alone has 12,799.
async function adminAddQuotes(pack, user, quotes) {
  assertAdminCanEditOfficial(pack, user);
  return insertQuotes(pack, quotes, { maxTotal: Infinity });
}

async function insertQuotes(pack, quotes, { maxTotal }) {
  if (!Array.isArray(quotes) || quotes.length === 0) throw new HttpError(400, 'No quotes given');
  if (quotes.length > LIMITS.MAX_QUOTES_PER_REQUEST) {
    throw new HttpError(400, `At most ${LIMITS.MAX_QUOTES_PER_REQUEST} quotes per upload`);
  }

  // Validate every quote first; report the line number of the first bad one.
  const clean = quotes.map((q, i) => {
    try {
      return {
        text: textField(q?.text, 'Quote', { min: 1, max: LIMITS.QUOTE_MAX_CHARS }),
        source: textField(q?.source, 'Source', { max: 100 }) || null,
        attribution: textField(q?.attribution, 'Attribution', { max: 100 }) || null,
        year: optionalYear(q?.year),
      };
    } catch (err) {
      throw new HttpError(400, `Quote ${i + 1}: ${err.message}`);
    }
  });

  if (pack.quote_count + clean.length > maxTotal) {
    throw new HttpError(400, `A pack can have at most ${maxTotal} quotes`);
  }

  // Same bulk-insert technique as the seed script (Step 1).
  const result = await db.query(
    `INSERT INTO quotes (pack_id, text, source, attribution, year)
     SELECT $1, t.text, t.source, t.attribution, t.year
       FROM unnest($2::text[], $3::text[], $4::text[], $5::smallint[]) AS t(text, source, attribution, year)
     ON CONFLICT (pack_id, lower(text)) DO NOTHING`,
    [pack.id, clean.map(q => q.text), clean.map(q => q.source), clean.map(q => q.attribution), clean.map(q => q.year)]
  );
  await db.query('UPDATE packs SET updated_at = now() WHERE id = $1', [pack.id]);
  return { added: result.rowCount, skipped_duplicates: clean.length - result.rowCount };
}

async function deleteQuote(pack, quoteId) {
  assertEditable(pack);
  const { rowCount } = await db.query('DELETE FROM quotes WHERE id = $1 AND pack_id = $2', [quoteId, pack.id]);
  if (!rowCount) throw new HttpError(404, 'Quote not found in this pack');
}

async function adminUpdateOfficialPack(pack, user, body) {
  assertAdminCanEditOfficial(pack, user);
  const f = parsePackFields({ ...pack, ...body });
  const { rows: [updated] } = await db.query(
    `UPDATE packs SET name = $2, description = $3, activity_description = $4,
                      source_label = $5, updated_at = now()
      WHERE id = $1 RETURNING *`,
    [pack.id, f.name, f.description, f.activity_description, f.source_label]
  );
  return updated;
}

async function adminDeleteQuote(pack, user, quoteId) {
  assertAdminCanEditOfficial(pack, user);
  const { rowCount } = await db.query('DELETE FROM quotes WHERE id = $1 AND pack_id = $2', [quoteId, pack.id]);
  if (!rowCount) throw new HttpError(404, 'Quote not found in this pack');
}

// ---------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------
// CSV rules: fields are separated by commas; a field containing a comma,
// a double quote or a line break is wrapped in double quotes, and any double
// quote inside it is doubled ("" ). Same format the uploader reads.
function csvField(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCsv(packId) {
  const { rows } = await db.query(
    'SELECT text, source, attribution, year FROM quotes WHERE pack_id = $1 ORDER BY id', [packId]
  );
  const lines = ['text,source,attribution,year',
    ...rows.map(q => [q.text, q.source, q.attribution, q.year].map(csvField).join(','))];
  // The leading \uFEFF ("byte order mark") tells Excel the file is UTF-8, so
  // Hindi or accented text opens correctly instead of as garbage symbols.
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------
// Changing status
// ---------------------------------------------------------------------
// The UPDATE only succeeds if the pack is STILL in an allowed status at the
// moment of writing ("WHERE status = ANY(...)"). If two admins click Approve
// at the same time, or someone double-clicks, exactly one update wins and
// the other gets "0 rows changed", so it fails cleanly. This is the database
// version of compare-and-swap (std::atomic::compare_exchange in C++).
async function transition(pack, action, user, { note } = {}) {
  const rule = TRANSITIONS[action];
  if (!rule) throw new HttpError(400, 'Unknown action');
  if (rule.who === 'admin' && !user.is_admin) throw new HttpError(403, 'Admins only');
  if (rule.who === 'author' && !pack.isAuthor) throw new HttpError(403, 'Only the author can do that');
  if (pack.is_official) throw new HttpError(403, 'Official packs are managed through the seed files');

  if (action === 'submit') {
    if (pack.quote_count < LIMITS.MIN_QUOTES_TO_SUBMIT) {
      throw new HttpError(400, `Add at least ${LIMITS.MIN_QUOTES_TO_SUBMIT} quotes before submitting (you have ${pack.quote_count})`);
    }
    if (!pack.activity_description) {
      throw new HttpError(400, 'Add an activity description before submitting');
    }
  }
  const reviewNote = (note || '').trim().slice(0, 500) || null;
  if ((action === 'reject' || action === 'unpublish') && !reviewNote) {
    throw new HttpError(400, 'Please give a reason, so the author knows what to fix');
  }

  const isReview = rule.who === 'admin';
  const { rows: [updated] } = await db.query(
    `UPDATE packs
        SET status       = $3,
            updated_at   = now(),
            submitted_at = CASE WHEN $3 = 'pending' THEN now() ELSE submitted_at END,
            review_note  = CASE WHEN $4 THEN $5 ELSE NULL END,
            reviewed_at  = CASE WHEN $4 THEN now() ELSE reviewed_at END,
            reviewed_by  = CASE WHEN $4 THEN $6::bigint ELSE reviewed_by END
      WHERE id = $1 AND status = ANY($2::text[])
      RETURNING *`,
    [pack.id, rule.from, rule.to, isReview, reviewNote, user.id]
  );
  if (!updated) {
    throw new HttpError(409, `Can't ${action} a pack that is "${pack.status}" (it may have just changed; refresh)`);
  }

  // A pack leaving the store: switch it off for everyone except its author,
  // and give anyone left with no packs the Bollywood pack back, so their
  // auto-renames don't suddenly stop.
  if (action === 'unpublish') {
    await db.query('DELETE FROM user_packs WHERE pack_id = $1 AND user_id <> $2', [pack.id, pack.created_by]);
    await db.query(
      `INSERT INTO user_packs (user_id, pack_id)
       SELECT s.user_id, (SELECT id FROM packs WHERE slug = 'bollywood')
         FROM user_settings s
        WHERE NOT EXISTS (SELECT 1 FROM user_packs up WHERE up.user_id = s.user_id)
       ON CONFLICT DO NOTHING`
    );
  }

  console.log(`[PACKS] ${action}: pack ${pack.id} "${pack.name}" ${pack.status} -> ${rule.to} by user ${user.id}`);
  return updated;
}

module.exports = {
  LIMITS, TRANSITIONS, loadPackForEditor, createPack, updatePack, deletePack,
  addQuotes, deleteQuote, transition,
  adminAddQuotes, adminUpdateOfficialPack, adminDeleteQuote, exportCsv,
};
