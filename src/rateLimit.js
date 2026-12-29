// =====================================================================
// Rate limiting: "at most N of these per time window, per key".
// =====================================================================
// Why Bandook needs it: Strava gives the whole APP one shared request
// budget (about 200 reads per 15 minutes). Without limits, one user spamming
// Rename, or someone posting fake webhook events, could use it all up and
// stop renames for everyone.
//
// Algorithm: a "fixed window" counter per key, kept in memory.
//   key = "rename:user:7"  ->  { count: 3, resetAt: 12:10:00 }
// Each attempt increments count; past `max` it's refused until resetAt.
// It's simple and good enough for one server. (Counters reset when the server
// restarts, which is fine for this purpose.)

const { HttpError } = require('./errors');

const windows = new Map();   // key -> { count, resetAt }

// Returns true if allowed (and counts it), false if over the limit.
function allow(key, max, windowMs) {
  const now = Date.now();
  let w = windows.get(key);
  if (!w || now >= w.resetAt) {
    w = { count: 0, resetAt: now + windowMs };
    windows.set(key, w);
  }
  if (w.count >= max) return false;
  w.count++;
  return true;
}

// Express middleware version. keyFn picks what to count by: the user's id
// for logged-in routes, the IP address otherwise.
function limit(name, max, windowMs, keyFn = req => (req.user ? `user:${req.user.id}` : `ip:${req.ip}`)) {
  return (req, res, next) => {
    if (!allow(`${name}:${keyFn(req)}`, max, windowMs)) {
      const minutes = Math.ceil(windowMs / 60000);
      throw new HttpError(429, `Too many requests. Please wait a few minutes and try again (limit: ${max} per ${minutes} min).`, 'RATE_LIMITED');
    }
    next();
  };
}

// Remove expired windows now and then so the Map doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [key, w] of windows) if (now >= w.resetAt) windows.delete(key);
}, 10 * 60 * 1000).unref();

const MINUTE = 60 * 1000;
module.exports = { allow, limit, MINUTE };
