# Step 2 — Strava login and per-user tokens

Step 1 gave every user a row in the database. Step 2 fills those rows:
anyone can click "Connect with Strava", get their own Bandook account, and
Bandook keeps a separate, encrypted set of Strava tokens for each person.

## The big picture: two kinds of "token"

This is the part that confuses most people, so let's separate them clearly:

| | Strava tokens | Bandook session token |
|---|---|---|
| Issued by | Strava | Our backend |
| Lets you | Read and rename that athlete's activities | Prove "I am Bandook user 7" to our backend |
| Lives in | Our database, **encrypted** | The user's browser |
| Expires | Access: 6 hours (auto-refreshed). Refresh: until revoked | 30 days, then log in again |
| Browser ever sees it? | **Never** | Yes |

v1 mixed these up: it handed Strava's access token to the browser and kept
the only copy of the refresh token in a file. v2 keeps Strava's tokens
strictly on the server.

## How login works (OAuth)

"OAuth" is the standard for "let app A act on your behalf at site B without
giving A your password". The flow, as implemented in `src/routes/auth.js`:

```
1. You click "Connect"  ->  GET /auth/strava/login
   The backend makes a random "state" value, stores it in a 10-minute cookie,
   and redirects you to Strava's consent screen.

2. You click "Authorize" on Strava
   Strava redirects to  GET /auth/strava/callback?code=...&state=...&scope=...

3. The backend checks:
   - state matches the cookie?       (proves the login was started by you)
   - you granted read AND write?     (you can untick boxes on Strava's screen)
     (Bandook asks for activity:read, not read_all; see docs/06-safety.md)
   then swaps the one-time code for tokens + your profile (POST /oauth/token),
   and creates or updates your user row.

4. The backend redirects to the frontend with a Bandook session token in the
   URL fragment:  .../auth/callback#token=eyJ...
```

**Why the fragment (`#...`)?** Browsers never send the part after `#` to any
server, so the token can't land in server logs. The frontend reads it, saves
it, and clears the address bar.

**What changed from v1:** v1's frontend received Strava's code and passed it
on. Now Strava redirects straight to the backend, so the client secret and
Strava tokens never pass through the browser.

## Session tokens (JWT), `src/auth.js`

A JWT is three base64 chunks: `header.payload.signature`.

```
payload   = {"sub": "7", "exp": 1767000000}      user id 7, expiry date
signature = HMAC_SHA256(JWT_SECRET, header + payload)
```

Anyone can *read* the payload, but nobody can *change* it without the
secret: edit `"sub": "7"` to `"8"` and the signature no longer matches.
So the server can trust the user id inside without storing sessions anywhere.

`requireAuth` is **middleware**: a function Express runs before a route
handler. It checks the signature and expiry, loads the user from the
database, and puts them in `req.user`. Put it in front of any route that
needs login:

```js
router.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user }));
```

**Why a header and not a cookie?** Our frontend and backend will live on
different domains. Browsers increasingly block cookies across domains (Safari
already does), but an `Authorization` header always works.

## Encrypted tokens, `src/crypto.js`

Strava tokens are encrypted with **AES-256-GCM** before going into the
database:

- **AES-256**: the cipher, with a 32-byte key from `TOKEN_ENCRYPTION_KEY`.
- **GCM**: also produces an "auth tag", a checksum that detects
  tampering. Decrypting modified data throws instead of returning garbage.
- **IV**: 12 random bytes, new each time, so the same token encrypts
  differently every time.

Stored as one string: `v1:<iv>:<tag>:<ciphertext>`. If someone gets a copy
of the database but not the server's environment variables, the tokens are
useless. After v1's leak, that's worth the extra 40 lines.

## Refreshing tokens safely, `src/tokens.js`

`getAccessToken(userId)` is what every Strava call uses:

1. Load the user's encrypted tokens.
2. If the access token has more than 5 minutes left, decrypt and return it.
3. Otherwise refresh it with Strava, save the new pair, and return the new
   access token.
4. If Strava says the refresh token is invalid (the user removed Bandook in
   their Strava settings), clear the tokens and report "please reconnect".

**The race condition.** Strava *rotates* refresh tokens: after a refresh,
the old refresh token dies immediately. Now imagine a webhook and a dashboard
click arrive at the same moment, both seeing an expiring token. Both send the
same refresh token to Strava. The first succeeds, and the second fails because
its token was just invalidated.

The fix is a `Map<userId, Promise>`. The first caller starts the refresh and
stores its promise. A promise is like a `std::future`: a value that arrives
later. Any caller arriving in the meantime awaits the *same* promise. One
refresh, everyone gets the result. The test showed two simultaneous calls
making exactly **one** refresh request.

This works because we run a single server process. With several processes,
we'd need a database lock instead.

## Errors, `src/errors.js` + `server.js`

Code anywhere can `throw new HttpError(404, 'Pack not found')`. Express 5
catches errors from async handlers automatically and sends them to one error
handler at the bottom of `server.js`. That handler turns `HttpError`s into
clean JSON responses, logs anything unexpected, and sends the user a generic
message. No try/catch is needed in every route (v1 had one in each).

## Other changes from v1

- **CORS restricted.** v1's `cors()` let *any* website call your API from a
  visitor's browser. v2 allows only our own frontend.
- **`/health` doesn't touch the database.** The keep-awake pinger (Step 7)
  will call it every 10 minutes. If it queried Neon, the database would never
  sleep and would use up the free compute allowance.
- **Rate-limit logging.** Every Strava call logs `rate usage 45,812` (15-minute
  and daily request counts). All users share one budget per app, so it's worth
  watching.
- **New users get the Bollywood pack switched on** automatically, so renaming
  works straight away.

## Files added in this step

```
src/config.js        all settings in one place; crashes early if one is missing
src/errors.js        HttpError
src/crypto.js        encrypt / decrypt Strava tokens
src/strava.js        every HTTP call to Strava
src/tokens.js        per-user token load / refresh (with the race-condition fix)
src/auth.js          session tokens (JWT), requireAuth, requireAdmin
src/users.js         create/update a user at login
src/routes/auth.js   /auth/strava/login and /auth/strava/callback
src/routes/me.js     /api/me, /api/activities (test), /api/me/disconnect
src/server.js        wires everything together
public/dev.html      temporary test page (not served in production)
scripts/generate-secrets.js   npm run secrets
```

## Testing it in Codespaces

See the checklist in the chat or the README. In short: fill `.env`, point
Strava's callback domain at your codespace, run `npm run dev`, open `/dev`,
and click Connect.
