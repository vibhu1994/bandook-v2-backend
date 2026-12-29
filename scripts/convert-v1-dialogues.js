// =====================================================================
// One-off script: convert v1's dialogues.json into v2's quote format.
// =====================================================================
// You only need this again if you re-import quotes from v1. The result is
// already committed at db/seed/quotes/bollywood.json.
//
// Usage:
//   node scripts/convert-v1-dialogues.js ../bandook-backend/dialogues.json
//
// v1 format:  { "dialogue": "...", "movie": "...", "year": 2016 }
// v2 format:  { "text": "...", "source": "...", "attribution": null, "year": 2016 }
//
// Cleaning done along the way (found by profiling the v1 file):
//   1. One quote starts with an invisible "byte order mark" character
//      (U+FEFF), left over from however the file was first created. Removed.
//   2. Runs of spaces/newlines are collapsed to a single space.
//   3. "Delhi-6" had year = 6: the hyphen in the title confused whatever
//      originally extracted the year. Fixed to 2009.
//   4. 137 quotes have no year (titles with hyphens like "Dil-E-Nadaan"). Left
//      as null — year is optional in v2 — and can be filled in by hand later.
//   5. Duplicates (same text ignoring case) are dropped. The v1 file had none,
//      but the check stays in case the file changes.

const fs = require('fs');
const path = require('path');

// Known bad years, keyed by movie title.
const YEAR_FIXES = { 'Delhi-6': 2009 };

function clean(s) {
  return String(s)
    .replace(/\uFEFF/g, '')   // strip byte order marks
    .replace(/\s+/g, ' ')     // collapse whitespace
    .trim();
}

function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: node scripts/convert-v1-dialogues.js <path to v1 dialogues.json>');
    process.exit(1);
  }

  const v1 = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  const seen = new Set();   // lower-cased texts we've already kept
  const out = [];
  let dropped = 0;

  for (const d of v1) {
    const text = clean(d.dialogue);
    const source = clean(d.movie);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) { dropped++; continue; }
    seen.add(key);

    let year = Number.isInteger(d.year) ? d.year : null;
    if (YEAR_FIXES[source] !== undefined) year = YEAR_FIXES[source];
    if (year !== null && (year < 1900 || year > 2100)) year = null;  // matches the DB CHECK

    out.push({ text, source, attribution: null, year });
  }

  const outPath = path.join(__dirname, '..', 'db', 'seed', 'quotes', 'bollywood.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // One quote per line keeps the file readable and makes git diffs small.
  fs.writeFileSync(outPath, '[\n' + out.map(q => '  ' + JSON.stringify(q)).join(',\n') + '\n]\n');

  console.log(`Read ${v1.length}, wrote ${out.length}, dropped ${dropped} -> ${outPath}`);
}

main();
