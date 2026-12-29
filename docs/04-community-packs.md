# Step 4 — Community packs and admin review

Users can now build their own quote packs, submit them, and once you
approve them as admin, everyone can switch them on from the store, with
credit to the creator.

## The life of a pack

```
draft ──submit (25+ quotes)──▶ pending ──approve──▶ approved  (in the store)
  ▲                               │
  └──────────withdraw─────────────┤
                                  └──reject + note──▶ rejected ──fix & resubmit──▶ pending
approved ──unpublish + note (admin takedown)──▶ rejected
```

| Status | Who sees it | Author can edit? |
|---|---|---|
| `draft` | Author (and admin) | Yes |
| `pending` | Author and admin | No: locked so you review exactly what was submitted. Withdraw to edit |
| `approved` | Everyone, in the store | No: changing it would skip review |
| `rejected` | Author, with your note | Yes, then resubmit |

## A state machine in one table, `src/packs.js`

Every allowed status change is one line:

```js
const TRANSITIONS = {
  submit:    { from: ['draft', 'rejected'], to: 'pending',  who: 'author' },
  withdraw:  { from: ['pending'],           to: 'draft',    who: 'author' },
  approve:   { from: ['pending'],           to: 'approved', who: 'admin'  },
  reject:    { from: ['pending'],           to: 'rejected', who: 'admin'  },
  unpublish: { from: ['approved'],          to: 'rejected', who: 'admin'  },
};
```

One function, `transition()`, applies any of them. It checks who's asking,
then the action's own rules:
- **submit:** at least 25 quotes (feature requirement) and an activity
  description.
- **reject / unpublish:** a note is required, so the author knows what to fix.

Want a new rule, for example "authors may delete approved packs"? Add a line
or change a condition here. Nothing else needs to change.

### Compare-and-swap: why double-clicks are safe

The status update is written as:

```sql
UPDATE packs SET status = 'approved' ... WHERE id = $1 AND status = ANY('{pending}')
```

The `AND status = ...` part makes the check and the write **one atomic
step** inside the database. If two Approve clicks arrive at the same moment,
the first changes the row, and the second finds the status is no longer
`pending`, so it changes 0 rows and gets a clean "can't approve" error. In
C++ terms this is `std::atomic::compare_exchange`. The test fired three
simultaneous approvals: one succeeded, two were refused.

### Taking a pack down

**Unpublish** removes an approved pack from the store, for example after a
copyright complaint. It's also switched off for every user who had enabled
it. Anyone left with *no* packs gets Bollywood back, so their auto-renames
don't suddenly stop working.

## Validation, `src/validate.js`

Every typed value is cleaned (invisible characters removed, spaces
collapsed) and length-checked on the server:

| Field | Rule |
|---|---|
| Pack name | 3–60 characters |
| Description | up to 300 |
| Activity description | up to 500, line breaks kept |
| Quote | 1–300 characters |
| Source / attribution | up to 100 each, optional |
| Year | 1900–2100, optional |

When adding quotes in bulk, the error names the bad line ("Quote 7: Year
must be between 1900 and 2100"). **Duplicates are skipped, not errors**, so
pasting the same list twice is harmless. The response says how many were
added and how many skipped.

**Anti-spam limits** (in `LIMITS`, change freely): 10 unpublished packs per
user, 1,000 quotes per pack, 500 quotes per upload.

**Slugs** (the URL name) come from the pack name: "Harry Potter Lines!" →
`harry-potter-lines`. If that's taken: `harry-potter-lines-2`. A name with no
Latin letters (say, all Hindi) gets a random slug like `pack-3fa9c1`.

## Credit to the creator

Approved packs show `created_by_name` (the author's Strava name) in the
store (`GET /api/packs`). The frontend will show "by Asha Runner" on each
pack card.

## Authors can test their own drafts

The renamer (Step 3) allows a pack if it's approved **or belongs to the
user**. So an author can enable their own draft and try it on their own
activities before submitting. Nobody else can use it until it's approved.

## New API endpoints

**Authors** (`src/routes/my-packs.js`, login required):

| Method & path | What it does |
|---|---|
| `GET /api/my/packs` | My packs, any status, with review notes |
| `POST /api/my/packs` | Create a draft: `{name, description, activity_description, source_label}` |
| `GET /api/my/packs/:id` | A pack with all its quotes, for the editor |
| `PUT /api/my/packs/:id` | Edit details (draft/rejected only) |
| `DELETE /api/my/packs/:id` | Delete (draft/rejected only) |
| `POST /api/my/packs/:id/quotes` | Add quotes: `{quotes: [{text, source, attribution, year}]}` |
| `DELETE /api/my/packs/:id/quotes/:quoteId` | Remove one quote |
| `POST /api/my/packs/:id/submit` | Send for review |
| `POST /api/my/packs/:id/withdraw` | Pull back from review |

**Admin** (`src/routes/admin.js`, admin login required):

| Method & path | What it does |
|---|---|
| `GET /api/admin/packs?status=pending` | Review queue, oldest first |
| `GET /api/admin/packs/:id` | Full pack for reviewing |
| `POST /api/admin/packs/:id/approve` | Publish to the store |
| `POST /api/admin/packs/:id/reject` | Send back, `{note}` required |
| `POST /api/admin/packs/:id/unpublish` | Take down, `{note}` required |
| `GET /api/admin/stats` | Users, connected users, pending packs, renames |

## Official packs and CSV upload (admin)

Harry Potter and Dota 2 start empty ("coming soon"). As admin you fill them
from the website:

- **Admin → Official packs**: edit an official pack's name, descriptions
  and source label, browse or search its quotes, delete single quotes.
- **CSV upload**: download the template (`text,source,attribution,year`),
  fill it in Excel or Google Sheets, and upload it. The *frontend* reads the
  file and sends the rows to `POST /api/admin/packs/:id/quotes` in batches of
  500. Community authors get the same uploader for their own packs, through
  their own endpoint.
- **CSV download** of any pack: `GET /api/admin/packs/:id/quotes.csv`
  (authors: `/api/my/packs/:id/quotes.csv`).

**Why the download matters:** quotes added on the website live only in the
database, not in the repo's seed files. Download a CSV now and then as a
backup.

**CSV format details** (handled for you, but good to know):
- A field containing a comma, a double quote or a line break is wrapped in
  double quotes, and quotes inside it are doubled:
  `"He said ""Always"", and meant it"`.
- Downloads start with an invisible byte order mark so Excel opens Hindi
  text correctly. The uploader ignores it.

**Paging through big packs:** Bollywood has 12,799 quotes, too many to send
to a browser at once. `GET /api/admin/packs/:id?offset=0&limit=100&q=mogambo`
returns one page plus the total. `COUNT(*) OVER ()` gets the total in the same
query as the page.

**One behaviour change in `db-setup`:** official packs are now created only
if missing. Re-running setup no longer overwrites their name or description,
so your edits on the website are safe. `packs.json` is just the starting point
for a fresh database.

| Method & path (admin) | What it does |
|---|---|
| `GET /api/admin/official-packs` | List official packs with counts |
| `PUT /api/admin/packs/:id` | Edit an official pack's details |
| `POST /api/admin/packs/:id/quotes` | Add quotes to an official pack (CSV batches) |
| `DELETE /api/admin/packs/:id/quotes/:quoteId` | Remove a quote from an official pack |
| `GET /api/admin/packs/:id/quotes.csv` | Download any pack as CSV |

Admins can't edit a *community* pack's quotes directly. That stays the
author's job, and you use reject or unpublish with a note to ask for changes.

## How it was tested

Two test accounts, "Asha" (an ordinary user) and the admin, went through the
whole lifecycle:
- Create; a duplicate name got a new slug; a too-short name was rejected.
- Submit blocked at 0 and at 24 quotes, and without an activity description.
- A bad year was rejected with its line number; duplicates were skipped (24
  added, 2 skipped).
- Editing while pending was blocked.
- Asha couldn't approve her own pack or open the admin queue.
- The pending pack stayed out of the store.
- Reject without a note was refused; with a note, Asha saw it, resubmitted,
  and it was approved.
- A second approve was refused, and three simultaneous approves gave one
  winner.
- After approval the store showed "by Asha Runner".
- Unpublish removed it from users and gave the admin Bollywood back.
