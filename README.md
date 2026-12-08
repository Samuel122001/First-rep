# All Hands Archive · DigitalTolk

An internal archive of every All Hands meeting. Slide decks and recordings are grouped **by month**, so employees can quickly find the material from any meeting. The look follows the DigitalTolk brand template (Jost/Figtree, `#231F20` and `#DE5D83`, the speech bubble).

## Features

- **Month cards by year**, with the latest meeting at the top and shortcuts to its presentation and recording.
- **Search**: by month and year, and **inside the text of every slide** (e.g. "fill rate" finds the right meeting).
- **In-browser preview**. PowerPoint files are converted to PDF on upload, and the first slide becomes a thumbnail.
- **Recordings are not stored**: only the SharePoint link is saved. Access to the video itself is still controlled in SharePoint.
- **Signed-in users** can upload new presentations and add recording links. The month is detected from the deck, or can be chosen manually.
- **Guest mode** ("Skip sign-in") to get started. Guests can view but not add anything. Turn it off with `ALLOW_GUEST=false`.

## Run locally

Requires Node.js 22.13 or later, and LibreOffice + poppler-utils for PowerPoint previews.

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. Sign in with an `@digitaltolk.com` address: locally the sign-in code is printed in the terminal instead of e-mailed (`MAIL_TRANSPORT=console`).

## Bulk import old decks

```bash
node scripts/import.js "/path/to/All Hands.zip" --dry-run
```

`--dry-run` shows which month each file lands on without saving anything. Then run it again without `--dry-run`. Files with "new all hands format" in the name are skipped (change with `--exclude`). Recording links can be added at the same time with `--recordings recordings.csv`, one line per recording:

```
2026-11,https://dtolk.sharepoint.com/sites/...,All Hands November 2026
```

Keep that CSV out of git: this repository should not contain internal links.

## Database and file storage

Everything is stored in **Neon** (project "All hands DB", branch `production`, region eu-central-1 / Frankfurt):

| Data | Neon (production) | Local fallback (development) |
|---|---|---|
| Metadata: months, decks, recording links, users, sessions, audit log | **Neon Postgres** via `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | SQLite file in `DATA_DIR` |
| Files: original decks, PDF previews, thumbnails | **Neon Object Storage**, private bucket `decks` (declared in `neon.ts`), via the AWS-standard `AWS_*` variables | Folder in `DATA_DIR/files` |

The tables are created automatically on first start. The app server itself keeps no data, so it can be restarted, redeployed or moved without losing anything.

**Getting the connection settings:** the project is linked with `neon init` (see `.neon` and `neon.ts`). `neon deploy` applies `neon.ts` (creates the `decks` bucket) and writes all variables to `.env.local`, which the app loads automatically and git ignores:

- `DATABASE_URL` – pooled, used by the web app
- `DATABASE_URL_UNPOOLED` – direct, used for schema setup and the bulk import
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` – the bucket

On a server, set the same variables as secrets instead. The Neon CLI needs a sign-in: `neon login` on a machine with a browser, or a `NEON_API_KEY` (Neon console → Account settings → API keys) in headless environments. Real environment variables always win over `.env.local`.

The bucket is **private**: files are only ever streamed through the app after the permission check, never linked to directly. Any other S3-compatible storage (e.g. Cloudflare R2) can be used instead by setting `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.

**Connection modes:** by default the app talks to Neon over the Postgres protocol (`pg`), which is right for a normal server. Where only HTTPS can get out (serverless/edge hosts, locked-down sandboxes), set `DB_TRANSPORT=http` to use Neon's serverless driver over HTTPS instead. Behind an outbound HTTPS proxy, also set `NODE_USE_ENV_PROXY=1` so database and storage traffic goes through it.

Load the archive (safe to run again – anything already there is skipped):

```bash
node scripts/import.js "/path/to/All Hands.zip" --recordings recordings.csv --by you@digitaltolk.com
```

## Deploying (production)

**Step-by-step for Render's free plan: [docs/DEPLOY.md](docs/DEPLOY.md)** (blueprint in `render.yaml`).

The included `Dockerfile` builds an image with LibreOffice and poppler, which are needed for previews. It runs on any container host (e.g. Render, Azure Container Apps or Azure App Service, Google Cloud Run). In production the app refuses to start without `DATABASE_URL` and a bucket, because a container's own disk is wiped on every deploy.

Set environment variables (see `.env.example`):

| Variable | Meaning |
|---|---|
| `NODE_ENV=production` | Secure cookies, HSTS, and real sign-in required |
| `BASE_URL` | The public address, e.g. `https://allhands.digitaltolk.com`. On Render it defaults to the `onrender.com` address |
| `AUTH_MODE` | `email` (one-time code), `entra` (Microsoft sign-in), or `none` (no sign-in yet: everyone browses read-only, needs `ALLOW_GUEST=true`) |
| `MAIL_TRANSPORT`, `MAIL_FROM`, `GRAPH_*` | Sending the sign-in codes, see *Sign-in* below |
| `LOGIN_CODE_SECRET` | Long random string; keys the stored code hashes |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | For `AUTH_MODE=entra`: from an app registration in Microsoft Entra ID. Redirect URI: `<BASE_URL>/auth/callback` |
| `ALLOWED_EMAIL_DOMAINS` | Default `digitaltolk.com` |
| `ADMIN_EMAILS` | Comma-separated addresses that can edit and delete everything |
| `ALLOW_GUEST` | `true` = show "Skip sign-in". Set to `false` once sign-in is in place |
| `RECORDING_HOSTS` | Allowed link hosts. Default `dtolk.sharepoint.com,dtolk-my.sharepoint.com` |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | Neon Postgres (see above) |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` | Neon Object Storage (see above) |
| `DATA_DIR` | Only used without a database / bucket configured. Must then be on a disk that is backed up |

Run it behind an HTTPS proxy (e.g. Azure App Service, nginx or Caddy).

## Sign-in

**Now: one-time code by e-mail** (`AUTH_MODE=email`). Users type their `@digitaltolk.com` address and get a 6-digit code by e-mail. The code is valid for 10 minutes, works once, and is burnt after 5 wrong tries. At most 5 codes are sent per address per hour, at least 30 seconds apart. Only a keyed hash of the code is stored.

The codes are sent from the address in `MAIL_FROM`:

- **`MAIL_TRANSPORT=graph` (recommended)**: sends through Microsoft 365 with Microsoft Graph. A Microsoft 365 admin creates an app registration in Microsoft Entra ID with the **application** permission `Mail.Send` (admin consent) and a client secret, then limits it to the sending mailbox only (an Exchange *application access policy* or *RBAC for Applications*), so it cannot send as anyone else. Set `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET` and `MAIL_FROM`. Codes are not saved in the mailbox's Sent Items.
- **`MAIL_TRANSPORT=smtp`**: any SMTP server (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
- **`MAIL_TRANSPORT=console`** (default outside production): the code is printed in the server log, for local testing.

**Later: Microsoft single sign-on** (`AUTH_MODE=entra`), see the table below.

## Security

- **Sign-in**: one-time code by e-mail to an address on an allowed domain (see *Sign-in*), later Microsoft Entra ID (OpenID Connect with PKCE, right tenant **and** allowed domain).
- **Sessions**: random, HttpOnly, SameSite cookies (`__Host-` prefix in production). Only a hash of the session is stored. Sessions expire after 8 hours.
- **CSRF protection**: every change requires a session-bound token and the right `Origin`.
- **Permissions**: guests can only read. Signed-in users can add material, but only edit or delete their own. Admins can change everything.
- **Files** are never served statically. Every download is permission-checked and logged, and file IDs are random and cannot be guessed.
- **Uploads**: the file type is checked from the content, not the name (a real PDF or PowerPoint package). Size is limited and duplicates are rejected.
- **Links**: only `https` links to DigitalTolk's SharePoint are accepted, so `javascript:` links and lookalike domains are rejected.
- **XSS**: strict Content-Security-Policy (no inline scripts or styles, no external sources). All text is set as text, never as HTML.
- **Scrapers and bots**: `robots.txt` blocks everything, `X-Robots-Tag: noindex, noai`, known bots, script clients and AI crawlers are blocked, and requests are rate-limited per IP (stricter for sign-in, files and uploads). Nothing can be read without a session.
- **Other**: security headers via Helmet, `Referrer-Policy: no-referrer` (SharePoint links don't leak), parameterised SQL and an audit log (`/api/audit`, admins only).

> Guest mode means anyone who can reach the address can view the material. Only use it while the site is on an internal network, and turn it off (`ALLOW_GUEST=false`) as soon as Microsoft sign-in is configured.
