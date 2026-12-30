# Nightly Costing Job — Server Setup

This guide sets up the **scheduled nightly costing job** on the Windows server
`192.168.1.190` (which hosts the codebase and the PostgreSQL DB).

The job runs four steps, in order: 

1. **Google Sheet costing sync** — calls the app's `/api/costing/refresh` endpoint
   (the same logic as the "Costing from sheet" button, `refreshCostingData`). It reads
   the "TENDER COSTING ATTACHMENT" Google Sheet and stores each docket's
   `attachmentUrl` from the sheet in the DB.
2. **Network costing-file search** — runs `scripts/scanCostingFiles.mjs`: it reads
   dockets that still have **no** `attachmentUrl` from the `SmartsheetTender` table,
   recursively searches the costing network folder, and stores the matching Excel file 
   path (encrypted) back in the DB. 
3. **Queue push** — runs `scripts/pushCostingToQueue.mjs`: it publishes a
   `COSTING_ATTACHMENT_PARSING` task per docket (with an attachment URL and no parsed
   costing yet) to RabbitMQ queue `automation-v2:parsing`, including `client_id`
   (from `AUTOMATION_V2_CLIENT_ID`) so automation-v2 can send the webhook back.
4. **Nightly breakdown report** — runs `scripts/costingJobReport.mjs`: it counts the
   post-job state — total tenders, network attachments (ENC1.), AppSheet/Drive URLs
   (http), dockets with no attachment, and dockets already parsed.

Every network-scan run (step 2) **and** the nightly breakdown (step 4) are recorded in
the **`CostingScanRun`** table and shown on the dashboard (sidebar → "COSTING SCAN
HISTORY"). Scan rows show searched/found/missing; "nightly" rows show
`Net · AppSheet · none · parsed · queued` (network attachments / AppSheet-Drive URLs /
no attachment / parsed costing / tasks published to the parsing queue).
Step 3 (`pushCostingToQueue.mjs`) writes its summary to `logs\last-queue-push.json`,
which step 4 reads for the `queued` count.

---

## 1. Prerequisites on the server

- Node.js (v20+; the repo is built/tested on Node 22/26) with `npm`.
- The repo checked out on the server filesystem, e.g. `D:\laser-tenders`.
- The costing network folder accessible from the server, e.g.:
  `\\192.168.1.242\dipankar roy\COSTING & INVOLVEMENT`
- `.env` present in the repo root with the values below.

## 2. Update code + install

```bat
cd /d D:\laser-tenders
git pull
npm ci
npx prisma generate
npx prisma migrate deploy
```

`npx prisma migrate deploy` creates the `CostingScanRun` table (no data changes to
existing tables).

> If you deploy via Docker (docker-compose), run the same two Prisma steps once before
> building, or exec them in the container after deploy.

## 3. Check `.env` on the server

Make sure these exist (values should match what the running app uses):

| Variable | Required value |
| --- | --- |
| `ENVIRONMENT` | `PROD` (so scripts use `DATABASE_URL`) |
| `DATABASE_URL` | `postgresql://<user>:<pass>@localhost:5432/quotation-backup` (or your DB) |
| `COSTING_FILE_NETWORK_PATH` | the costing folder path the server can read. **Use the UNC path** `\\192.168.1.242\dipankar roy\COSTING & INVOLVEMENT` so the scheduled task works even when no user is logged in (a mapped `Z:` is per-login-session and may be missing). |
| `TYPE_TEST_FILES_PATH` | the `Updated TTR` folder on the office file server, as the app can read it. Default `\\192.168.1.242\tender laser\MD Work\Updated TTR`. The Type test page opens certificate PDFs from here (and from its parent folder, for the few links that point one level up). In Docker it is set in `docker-compose.yml` to `/mnt/condutor/Updated TTR`, on the `infrastructure_condutor` volume that tender-executive-dashboard also uses. |
| `COSTING_PATH_ENCRYPTION_KEY` | **MUST be identical** to the key already used on other machines. Existing encrypted paths in the DB were encrypted with this key; if it differs, decrypting old records and the dashboard download will break. |
| `COSTING_NIGHTLY_SCAN_LIMIT` | dockets to search per run (e.g. `500`). **Set this** so each night finishes in time (see below). |
| `COSTING_SCAN_RETRY_DAYS` | optional; how many days before a docket that was searched but not found is retried (default `7`). |
| `WORKER_API_KEY` | **required for step 1.** Sent by the trigger script as `x-api-key` to the app's `/api/costing/refresh`. |
| `COSTING_SYNC_APP_URL` | optional; base URL of the running app used by the trigger script (default `http://localhost:4173`). |
| `GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY` | **required for step 1.** These live in the **app's** env (`.env.production` for Docker); the running app needs them to read the Google Sheet. |
| `RABBITMQ_URL` | **required for step 3.** e.g. `amqp://guest:guest@192.168.1.190:5672` — the queue push publishes `automation-v2:parsing` tasks here. |
| `AUTOMATION_V2_CLIENT_ID` | **required for webhooks.** The `whk_…` client ID from the automation-v2 `/webhooks` page. It is added to every `COSTING_ATTACHMENT_PARSING` payload; without it the job runs but no webhook is sent back. |
| `AUTOMATION_V2_WEBHOOK_SECRET` | optional. The `whsec_…` secret used to verify inbound webhooks on `/api/costing/parsed`. When unset, signature verification is skipped (flow works but the endpoint is unauthenticated). |

> **Step 1 needs the app running.** The sheet sync is triggered via the running app at
> `COSTING_SYNC_APP_URL` (default `http://localhost:4173`). If the app is down, step 1
> logs a failure but steps 2 and 3 still proceed.
>
> **Step 3 publishes real tasks.** Dockets that are already parsed (have `cvaValue` /
> `proposedQty`) are skipped, so re-running it nightly is safe.

> **Why a limit is needed:** searching one docket can take 30–60s (it walks the costing
> tree recursively). Scanning all ~1,778 missing dockets in one go would run 10–20h. The
> script only picks dockets that were **never attempted or not retried for
> `COSTING_SCAN_RETRY_DAYS` days**, oldest-attempt first, so a nightly `--limit`/limit
> env makes steady progress and every missing docket gets searched within a few nights.
> Found files are stored immediately; not-found dockets are retried after the retry
> window (files often appear later).

## 4. Test the job once (manual)

Test step 1 (sheet sync via the app — needs the app running, e.g. dev on `:4123` or
prod on `:4173`):

```bat
cd /d D:\laser-tenders
set COSTING_SYNC_APP_URL=http://localhost:4173
node scripts/triggerCostingSheetSync.mjs
```

Expect output like `[SheetSync] OK — matched 3417/5249`.

Then test step 2 (network scan):

```bat
node scripts/scanCostingFiles.mjs --limit 5
```

Expect output like:

```
[ScanCosting] Processing 5 dockets...
[ScanCosting] ── SUMMARY ──
Processed  : 5
Matched    : 3
Not found  : 2
Failed     : 0
Remaining  : 1775
```

Then check the dashboard — "COSTING SCAN HISTORY" should show a new row.

Then test step 3 (queue push — publishes to RabbitMQ):

```bat
node scripts/pushCostingToQueue.mjs --limit 5
```

Expect output like:

```
[QueuePush] 5 eligible (3417 no-url, 1827 already parsed)
[QueuePush] Connecting to RabbitMQ...
[QueuePush] ── SUMMARY ──
Eligible         : 5
Published        : 5
Failed           : 0
Skipped (no URL) : 3417
Skipped (parsed) : 1827
```

> Each searched docket sets its `costingScanAttemptedAt`. Not-found dockets are retried
> after `COSTING_SCAN_RETRY_DAYS` (default 7), so leave the nightly job running even
> after a backfill — new tenders arrive from Smartsheet and files appear over time.

Then test step 4 (nightly breakdown report):

```bat
node scripts/costingJobReport.mjs
```

Expect output like:

```
[JobReport] ── NIGHTLY COSTING BREAKDOWN ──
Total tenders        : 5293
Network attachments  : 25
AppSheet/Drive URLs  : 3652
No attachment        : 1616
Parsed costing       : 3553
```

## 5. Create the scheduled task (Windows Task Scheduler)

Use the wrapper `run-costing-scan.cmd` (it `cd`s to the repo, runs **step 1 sheet sync,
step 2 network scan, step 3 queue push, step 4 breakdown report**, and writes console
output to `logs\costing-scan-console.log`).
No re-registration is needed if you already created the task — it runs this file fresh
each time, so just deploy the updated `.cmd`.

Register as **"run whether user is logged on or not"** so it runs nightly even with no
one logged in. Set the time (`/ST`, 24-hour format) to your preferred time:

```bat
schtasks /Create /TN "LaserTender_CostingScan" ^
  /TR "D:\laser-tenders\run-costing-scan.cmd" ^
  /SC DAILY /ST 02:00 /RL HIGHEST ^
  /RU <DOMAIN\User or Machine\User> /RP <password> /F
```

Optional extras:

```bat
rem Run as soon as possible if the machine was off at start time:
schtasks /Change /TN "LaserTender_CostingScan" /RI 60 /DU 04:00
```

Verify:

```bat
schtasks /Query /TN "LaserTender_CostingScan" /V /FO LIST
```

To test the task immediately:

```bat
schtasks /Run /TN "LaserTender_CostingScan"
```

## 6. Check the reports

- **Dashboard**: side panel → "COSTING SCAN HISTORY" lists the last 15 runs. Scan rows
  show status, found/matched, missing, failed, duration. "nightly" rows show
  `Net · AppSheet · none · parsed · queued` (network / AppSheet-Drive /
  no-attachment / parsed / published to the parsing queue).
- **Logs** (in `D:\laser-tenders\logs\`):
  - `costing-scan-console.log` — master timeline: STEP banners + each step's full
    output, accumulating every run.
  - `costing-sheet-sync.log` — step 1 (latest run only).
  - `costing-network-scan.log` — step 2 (latest run only).
  - `costing-queue-push.log` — step 3 (latest run only).
  - `costing-job-report.log` — step 4 (latest run only).
- **Console**: when the job runs in a visible window, each step prints
  `===== STEP n: ... START/DONE/FAILED =====` so you can watch progress live.

---

## Automatic daily Refresh + Allocate (triggered by ofelia)

Separate from the nightly costing job above. Once a day, **ofelia** (the scheduler in the
`infrastructure` repo) calls the app, and the app does what the dashboard's
**Refresh Data** and **Allocate tender** buttons do. The buttons keep working as before.

- **URL the app exposes:** `POST /api/scheduler/daily-refresh-allocate` with header
  `x-api-key: <WORKER_API_KEY>` (same key as `/api/costing/refresh`). A `GET` with the
  key only checks the key and returns `{"auth":"ok"}`. Body `{"allocate": false}` runs
  the refresh only.
- **Where the schedule lives:** `infrastructure/ofelia/config.ini`, job
  `laser-tender-daily-refresh-allocate` (07:00 IST), which runs
  `ofelia/scripts/api/laser-tender-daily-sync.sh`. Change the time there, not in this app.
- **Settings:**
  - app (`D:laser-tender.env.production`): `WORKER_API_KEY`
  - ofelia (the infrastructure `.env`): `LASER_TENDER_SERVER=http://laser-tender:4173`
    and `LASER_TENDER_API_KEY` = the same value as the app's `WORKER_API_KEY`.
    After changing them: `docker compose up -d ofelia`.
- Each run does the refresh first, then the allocation. If the refresh does not complete
  (or saves nothing), allocation is skipped and the job reports `"success": false`, which
  ofelia records as a failed run.
- The daily refresh re-reads **every row** of the Smartsheet enquiry and item sheets (about
  3 minutes, measured 27 Nov 2026), because Smartsheet's "rows modified since" filter misses
  some changed rows. The **Refresh Data** button still reads only the rows Smartsheet reports
  as modified, so it stays quick. The ofelia timeout must allow for these 3 minutes too.
  By hand: `npm run sync:smartsheet -- --full`.
- After the allocation the same run re-reads every Google Sheet in `sync/sheets.config.json`
  (rates, BOM, ERP dumps, pre-approved GTP, every tab of the Car Maintenance sheet, then rebuilds
  table `car` from its Full Car List). This adds a few minutes, so the timeout in the
  ofelia script must allow for it. A sheet that fails keeps yesterday's data and does **not**
  make the job fail: look at `"sheets"` in the response, `findstr "Google Sheets"` in the app
  log, or the `sync_log` table. The **Refresh Data** button does not run this part.
- Auto-allocation follows the same rules as the button and is just as permanent: an
  assigned tender cannot be reassigned from the dashboard.
- **Run it once by hand:** `docker exec ofelia sh /scripts/api/laser-tender-daily-sync.sh`
- **Check it ran:** `docker logs ofelia` (job result) and
  `docker logs laser-tender | findstr DailyJobs` (`Refresh done`, `Allocation done`).
- The old in-app timer settings `AUTO_DAILY_RUN_TIME_IST` / `AUTO_ALLOCATE_AFTER_REFRESH`
  are no longer used and can be removed from `.env.production`.

---

## Login (NextAuth)

Anyone can view the dashboards without signing in. Editing a tender or running an action
(Refresh Data, Allocate tender, costing scan, queue push, Sales Contract sync) needs a
signed-in user. Pages: `/signup`, `/signin`; **Sign out** is in the top bar.

- **Settings in `.env.production`:**
  - `NEXTAUTH_SECRET` — a long random value that signs the login cookie. Generate one with
    `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
    Changing it signs everyone out.
  - `AUTH_TRUST_HOST=true` — NextAuth follows the address of each request, so
    `http://<server>:4173` and the deployed domain both work from one process.
    **Leave `NEXTAUTH_URL` unset**: when it is set, NextAuth ignores `AUTH_TRUST_HOST`.
  - `AUTH_GOOGLE_ORIGIN` — the deployed https address, e.g. `https://tender.example.com`.
    Google sign-in always runs there (Google does not accept a LAN address), so a Google
    login ends up signed in on the domain, not on `:4173`. Password login works on both.
  - Leave `AUTH_COOKIE_SECURE` unset while `:4173` is served over plain http.
- **The first user to sign up becomes ADMIN**; everyone after that is USER. Create the
  admin account right after deploying. Roles are stored but nothing is restricted by role yet.
- **A forgotten password** is reset by an admin on `/people` (a random one-time password, shown once); the person then
  chooses their own on `/password`. Keep at least two admins, so one can reset the other.
- The scheduled jobs (`/api/scheduler/*`, `/api/costing/*`) do not use login; they keep
  using `WORKER_API_KEY`.
- Needs the `User` table from the `20261124120000_enquiry_platform` migration.

---

## Troubleshooting

- **`[QueuePush] RABBITMQ_URL is not set` / connect failure** → ensure `RABBITMQ_URL`
  is in the repo `.env` and RabbitMQ is reachable (e.g. `192.168.1.190:5672`). Step 3
  is skipped on failure but steps 1–2 still run.
- **`[SheetSync] Request failed: ...`** → the app isn't reachable at
  `COSTING_SYNC_APP_URL` (default `http://localhost:4173`). Confirm the app is running
  and the port is right.
- **`[SheetSync] ... reported failure` / HTTP 401** → `WORKER_API_KEY` in the repo `.env`
  doesn't match the app's `WORKER_API_KEY`.
- **Sheet sync returns `matched 0`** → the running app lacks the Google creds
  (`GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY`) in its env, or it has no network access
  to `sheets.googleapis.com`. The network scan step still runs.
- **`[CostingFileFinder] Network path not accessible: ...`** → the task's account cannot
  reach the share. Use the UNC path in `COSTING_FILE_NETWORK_PATH` and confirm the task
  user has read access to `\\192.168.1.242\dipankar roy`.
- **`Decryption failed` / download broken after deploy** → `COSTING_PATH_ENCRYPTION_KEY`
  differs from the key used to write the old encrypted paths. Restore the original key.
- **Run shows `status: error` in history** → see `logs\costing-scan-console.log` for the
  exception; the DB row's `error` column also stores the message.
- **No new history row** → the task ran but couldn't write the run log (check console
  log for "Could not create run log"). Usually a `.env`/DB connectivity issue.
- **A run never finishes / takes many hours** → each docket search can take 30–60s. Set
  `COSTING_NIGHTLY_SCAN_LIMIT` (e.g. `500`) in `.env` so the task completes in the
  overnight window and lets the retry logic cover the rest over subsequent nights.
- **Skipped dockets when no limit set** → the script only picks dockets whose
  `costingScanAttemptedAt` is null or older than `COSTING_SCAN_RETRY_DAYS`. If you want
  to force a re-search of everything immediately, lower the retry days or clear the
  column: `node -e "...prisma.smartsheetTender.updateMany({data:{costingScanAttemptedAt:null}})"`.
## Enquiry platform (own database for enquiries)

New tables come from `prisma/migrations/20261124120000_enquiry_platform`. Until they are deployed and filled, the dashboard keeps reading `SmartsheetTender` as before. Deploy order:

```
npm run prisma:migrate                    # applies the migration
npm run db:seed                           # parties, utilities, ERP items, dropdowns
npm run sync:smartsheet -- --sheet all    # Sales Enquiry 3 + item lists ERP 9/10/11 (add --dry-run to test in memory)
npm run db:seed                           # again: aligns the docket counter
npm run sync:gsheets                      # Google tabs -> sheet_snapshot, rm_rate, non_chain_bom
```

- "Refresh Data" and the daily job then keep the enquiry tables up to date.
- `npm run parity` compares Smartsheet with the database (exit code 1 = differences).
- `npm run sync:mirror` WRITES dashboard-created rows to Smartsheet (formula columns are skipped). It has never been run against the live sheet: try it with `-- --dry-run` first. Formula results (Account Holder, Difference in Days, ...) do not come back into the dashboard for those rows yet.
- `npm run sync:gsheets` also fills `freight_rate`, `drum_master` and `drums_per_truck` from the CLAUDE COSTINGS spreadsheet (shared with the service account on 24 Nov 2026).
- Docs: `docs/enquiry-platform/`.

## Enquiry mails: enquiries created from mail

The dashboard reads Laser enquiry mails from the Email Dashboard (`GET /api/db-emails/enquiries`), links each one to its
enquiry when that already exists, and otherwise reads it with AI and creates a `PENDING-n` enquiry with the fields filled.
Page: **Enquiry > Enquiry mails**. Nothing is sent to anyone and nothing is written to Smartsheet or the Email Dashboard.

- **Needs the migration** `prisma/migrations/20261127150000_enquiry_mail` (table `enquiry_mail`, column `enquiry.field_source`).
  Until it is deployed the page says so and no run does anything.
- **Settings** (`.env` / `.env.production`):
  - `EMAIL_DASHBOARD_URL` and `ENQUIRY_FEED_API_KEY`: the feed and its key (the same key as in the Email Dashboard).
  - `CLAUDE_API_KEY`: the AI reading. Without it mails are stored and linked but none is read or created.
  - `MAIL_AI_MODEL` (default `claude-haiku-5-5`), `MAIL_AI_ESCALATE_MODEL` (default `claude-sonnet-5-5`, `none` to switch
    the second reading off), `MAIL_AI_MAX_PER_RUN` (default 25 mails read per run).
- **Schedule:** ofelia should call `POST /api/scheduler/enquiry-mail-sync` every 10 minutes with the same key as the daily
  job (`WORKER_API_KEY`). `GET` on the same address only checks the key. The **Check mail now** button on the page does one
  run by hand.
- **By hand:** `npm run sync:mail -- --dry-run` reads the live feed and reports what a run would do, without writing or
  calling AI. `npm run sync:mail` does one real run.
- **Duplicates:** a mail whose subject and sender match an existing enquiry is linked, never created. A mail that only looks
  like an existing one goes to **To review**. After every Smartsheet sync, a mail-created `PENDING-n` enquiry that the team
  has meanwhile entered in Smartsheet is retired if nobody edited it, or flagged for review if somebody did.
- **Accuracy and cost:** `npm run mail:eval` re-runs the accuracy check against the team's own entries (it spends about one
  US dollar). The page shows each day's AI cost.
