// =====================================================================
// Encrypting Strava tokens before they go into the database.
// =====================================================================
// v1 committed live Strava tokens to a public repo. To make sure a leaked
// database (or a careless screenshot of a table) is useless on its own, v2
// stores tokens ENCRYPTED. The key lives only in the server's environment
// variables, never in the database or the code.
//
// Algorithm: AES-256-GCM, the standard choice for this job.
//   * AES-256 : the cipher. A 32-byte key scrambles the data.
//   * GCM     : a mode that also produces an "auth tag", a checksum that
//               detects tampering. Decrypting tampered data throws an error
//               instead of returning garbage.
//   * IV      : "initialisation vector", 12 random bytes, new for EVERY
//               encryption. It makes encrypting the same token twice give
//               different output. It isn't secret; we store it next to the data.
//
// Stored format (one string):   v1:<iv>:<tag>:<ciphertext>   (each part base64)
// The "v1:" prefix lets us change the format later without breaking old rows.

const crypto = require('crypto');
const { TOKEN_ENCRYPTION_KEY } = require('./config');

const KEY = Buffer.from(TOKEN_ENCRYPTION_KEY, 'base64');
if (KEY.length !== 32) {
  throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded. Run: npm run secrets');
}

function encrypt(plainText) {
  if (plainText == null) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

function decrypt(stored) {
  if (stored == null) return null;
  const [version, ivB64, tagB64, dataB64] = stored.split(':');
  if (version !== 'v1') throw new Error('Unknown encrypted token format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt };
