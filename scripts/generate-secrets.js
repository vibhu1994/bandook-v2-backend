// Prints two fresh random secrets to paste into .env (and later into Render).
// Usage: npm run secrets
//
// Each run gives different values. Generate them ONCE per environment and
// keep them: changing TOKEN_ENCRYPTION_KEY later makes every stored Strava
// token unreadable (users would just have to log in again), and changing
// JWT_SECRET logs everyone out.

const crypto = require('crypto');

console.log(`JWT_SECRET=${crypto.randomBytes(48).toString('base64url')}`);
console.log(`TOKEN_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('base64')}`);
console.log(`STRAVA_WEBHOOK_VERIFY_TOKEN=${crypto.randomBytes(16).toString('hex')}`);
console.log(`INTERNAL_SECRET=${crypto.randomBytes(24).toString('base64url')}`);
