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

## Deploying (production)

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
| `DATA_DIR` | Where the database and files are stored. Put it on a disk that is backed up |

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
