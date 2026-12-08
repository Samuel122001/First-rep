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

Then open http://localhost:3000. In test mode (`AUTH_MODE=dev`) you sign in with just an `@digitaltolk.com` address. **Test mode refuses to start in production.**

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

The app keeps two kinds of data, and each can live locally or in a free cloud service:

| Data | Local (development) | Production (free) |
|---|---|---|
| Metadata: months, decks, recording links, users, sessions, audit log | SQLite file in `DATA_DIR` | **PostgreSQL** via `DATABASE_URL` – e.g. [Neon](https://neon.tech) free plan |
| Files: original decks, PDF previews, thumbnails | Folder in `DATA_DIR/files` | **S3-compatible bucket** via `S3_*` – e.g. [Cloudflare R2](https://developers.cloudflare.com/r2/) free tier |

The tables are created automatically on first start. With both set, the app server itself keeps no data, so it can be restarted, redeployed or moved without losing anything.

**Recommended free setup** (check each provider's current free limits; at the time of writing they are well above what this archive needs):

1. **Neon** (PostgreSQL): the project is linked with `neon init` (see `neon.ts`). Run `neon deploy` (or `neon env pull`) to write `DATABASE_URL` (pooled – used by the web app) and `DATABASE_URL_UNPOOLED` (direct – used for schema setup and the bulk import) to `.env.local`, which the app loads automatically and git ignores. On a server, set the same two variables as secrets instead. The CLI needs a Neon sign-in: `neon login` on a machine with a browser, or a `NEON_API_KEY` from the Neon console in headless environments. Neon's free plan scales to zero when idle and wakes on the next request.
2. **Cloudflare R2** (files): create a bucket (EU jurisdiction), keep it **private** (no public access, no custom domain), and create an R2 API token with *Object Read & Write* for that bucket only. Set `S3_BUCKET`, `S3_ENDPOINT` (`https://<account-id>.eu.r2.cloudflarestorage.com` for EU buckets), `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Files are only ever streamed through the app after the permission check, never linked to directly.

Then load the archive:

```bash
node scripts/import.js "/path/to/All Hands.zip" --recordings recordings.csv --by you@digitaltolk.com
```

Run it with the same `DATABASE_URL` and `S3_*` variables as the server. The import can safely be run again: anything already in the archive is skipped.

## Deploying (production)

The included `Dockerfile` builds an image with LibreOffice and poppler, which are needed for previews. It runs on any container host (e.g. Azure Container Apps or Azure App Service, Render, Railway or Fly.io).

Set environment variables (see `.env.example`):

| Variable | Meaning |
|---|---|
| `NODE_ENV=production` | Secure cookies, HSTS, and real sign-in required |
| `BASE_URL` | The public address, e.g. `https://allhands.digitaltolk.com` |
| `AUTH_MODE=entra` | Sign in with Microsoft (DigitalTolk's Office 365 accounts) |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | From an app registration in Microsoft Entra ID. Redirect URI: `<BASE_URL>/auth/callback` |
| `ALLOWED_EMAIL_DOMAINS` | Default `digitaltolk.com` |
| `ADMIN_EMAILS` | Comma-separated addresses that can edit and delete everything |
| `ALLOW_GUEST` | `true` = show "Skip sign-in". Set to `false` once sign-in is in place |
| `RECORDING_HOSTS` | Allowed link hosts. Default `dtolk.sharepoint.com,dtolk-my.sharepoint.com` |
| `DATABASE_URL` | PostgreSQL connection string (see above) |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Private file bucket (see above) |
| `DATA_DIR` | Only used without `DATABASE_URL` / `S3_BUCKET`. Must then be on a disk that is backed up |

Run it behind an HTTPS proxy (e.g. Azure App Service, nginx or Caddy).

## Security

- **Sign-in**: Microsoft Entra ID (OpenID Connect with PKCE). The account must belong to the right tenant **and** have an email address on an allowed domain.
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
