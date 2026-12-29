// =====================================================================
// Manage the Strava webhook subscription (used at deploy time, Step 7).
// =====================================================================
// A Strava app can have only ONE webhook subscription, pointing at one URL.
// v1's subscription still points at the v1 Render server, so when v2 goes
// live we delete that one and create a new one for v2.
//
// Usage:
//   npm run webhook -- view
//   npm run webhook -- delete <subscription id>
//   npm run webhook -- create https://<your-v2-backend>.onrender.com/webhook
//
// "create" only works while the v2 server is running at that URL, because
// Strava immediately calls GET /webhook to verify it.

const config = require('../src/config');

const BASE = `${config.STRAVA_API_BASE}/push_subscriptions`;
const auth = { client_id: config.STRAVA_CLIENT_ID, client_secret: config.STRAVA_CLIENT_SECRET };

async function show(res) {
  const text = await res.text();
  console.log(res.status, text || '(empty)');
}

async function main() {
  const [command, arg] = process.argv.slice(2);

  if (command === 'view') {
    await show(await fetch(`${BASE}?${new URLSearchParams(auth)}`));
  } else if (command === 'delete' && arg) {
    await show(await fetch(`${BASE}/${arg}?${new URLSearchParams(auth)}`, { method: 'DELETE' }));
  } else if (command === 'create' && arg) {
    if (!config.STRAVA_WEBHOOK_VERIFY_TOKEN) throw new Error('Set STRAVA_WEBHOOK_VERIFY_TOKEN in .env first (npm run secrets)');
    await show(await fetch(BASE, {
      method: 'POST',
      body: new URLSearchParams({ ...auth, callback_url: arg, verify_token: config.STRAVA_WEBHOOK_VERIFY_TOKEN }),
    }));
    console.log('If that printed an "id", put it in STRAVA_WEBHOOK_SUBSCRIPTION_ID.');
  } else {
    console.log('Usage: npm run webhook -- view | delete <id> | create <callback url>');
  }
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
