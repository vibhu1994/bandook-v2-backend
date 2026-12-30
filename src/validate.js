// =====================================================================
// Input checking for anything users type (pack names, quotes, ...).
// =====================================================================
// Rule of thumb: never trust input from the browser. The frontend can be
// skipped entirely (anyone can send HTTP requests by hand), so the server
// re-checks everything before it touches the database.

const { HttpError } = require('./errors');

// Tidy free text: remove invisible control characters and byte order marks,
// collapse runs of whitespace, trim the ends.
function cleanText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Expected text');
  return value
    .replace(/[\u0000-\u001F\u007F\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Same, but keeps line breaks (for multi-line descriptions).
function cleanMultiline(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Expected text');
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\uFEFF]/g, ' ')
    .split('\n').map(line => line.replace(/\s+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Clean a text field and enforce a length range. `label` is used in the
// error message the user sees.
function textField(value, label, { min = 0, max }) {
  const text = cleanText(value);
  if (text.length < min) throw new HttpError(400, min === 1 ? `${label} is required` : `${label} must be at least ${min} characters`);
  if (text.length > max) throw new HttpError(400, `${label} can be at most ${max} characters`);
  return text;
}

function optionalYear(value) {
  if (value === undefined || value === null || value === '') return null;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new HttpError(400, `Year must be between 1850 and 2100 (got "${value}")`);
  }
  return year;
}

// "Bollywood Classics!" -> "bollywood-classics". Used for pack URLs.
function slugify(name) {
  return name
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')   // é -> e
    .replace(/[^a-z0-9]+/g, '-')                        // anything else -> '-'
    .replace(/^-+|-+$/g, '')                            // trim '-' at the ends
    .slice(0, 40)
    .replace(/-+$/g, '');
}

module.exports = { cleanText, cleanMultiline, textField, optionalYear, slugify };
