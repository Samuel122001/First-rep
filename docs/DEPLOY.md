# Deploying to Render (free plan)

The archive runs as one Docker web service on Render. Data stays where it is today:
records in Neon Postgres, deck files in the Neon Object Storage bucket `decks`.
Nothing in the code or the database changes when you deploy.

**Cost:** 0 kr. Render's free plan needs no card. The service sleeps after 15 minutes
without visitors; the next visit wakes it in about a minute.

## 1. Create the service from the blueprint

The repository contains `render.yaml`, which sets up everything below for you.

1. Sign in at render.com with GitHub.
2. **New → Blueprint**. Pick the repository `first-rep` and the branch `All-Hands-Directory`.
   (If the repository is not listed: *Configure GitHub* → give Render access to it.)
3. Render shows the service `dt-all-hands-archive` (Docker, Free, Frankfurt) and asks for
   the values marked *sync: false*. Fill them in from your local `.env.local`
   (open it in a text editor – copy each value without quotes):

   | Key | Where it comes from |
   |---|---|
   | `DATABASE_URL` | `.env.local` |
   | `DATABASE_URL_UNPOOLED` | `.env.local` |
   | `AWS_ACCESS_KEY_ID` | `.env.local` |
   | `AWS_SECRET_ACCESS_KEY` | `.env.local` |
   | `AWS_ENDPOINT_URL_S3` | `.env.local` |
   | `AWS_REGION` | `.env.local` |
   | `ADMIN_EMAILS` | Your work address (comma-separated if more than one) |

   The other values are already set by the blueprint:
   `NODE_ENV=production`, `TRUST_PROXY=1`, `AUTH_MODE=none`, `ALLOW_GUEST=true`,
   and a random `LOGIN_CODE_SECRET`.
4. **Apply**. The first build takes about 5–10 minutes (it installs LibreOffice).
5. When the log says `All Hands Archive running at https://….onrender.com`, open that address.

`BASE_URL` is not needed: the app uses the address Render gives it (`RENDER_EXTERNAL_URL`).
Set `BASE_URL` only when you add your own domain (step 4).

> Never paste the Neon values in a chat, an e-mail or a file in the repository.
> They only belong in Render's *Environment* page and in your local `.env.local`.

### Without the blueprint (manual set-up)

*New → Web Service* → the repository → **Language: Docker**, Branch `All-Hands-Directory`,
Region *Frankfurt*, Instance type *Free*, Health check path `/healthz`. No build or start
command is needed (the Dockerfile has them). Then add all the variables in the table above,
plus `NODE_ENV=production`, `TRUST_PROXY=1`, `AUTH_MODE=none`, `ALLOW_GUEST=true` and
`LOGIN_CODE_SECRET` (*Generate*).

## 2. Check that it works

- The welcome page shows **Open the archive →**.
- All months are there, with thumbnails, and a presentation opens in the browser.
- `https://<your-address>/healthz` answers `{"ok":true}`.

If the deploy fails, open **Logs**. A missing value shows up as, for example,
`Missing DATABASE_URL …` – add it under **Environment** and Render redeploys.

## 3. Turn on sign-in (when IT has set up e-mail sending)

Until then `AUTH_MODE=none`: everyone can browse, nobody can upload or delete.

When IT has created the Microsoft Graph app registration (see *Sign-in* in the README),
change these under **Environment**:

| Key | Value |
|---|---|
| `AUTH_MODE` | `email` |
| `MAIL_TRANSPORT` | `graph` |
| `MAIL_FROM` | The address the codes are sent from |
| `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET` | From IT |

Later, to require sign-in for everyone: `ALLOW_GUEST=false`.

## 4. Optional: own domain

Render → the service → **Settings → Custom Domains** → e.g. `allhands.digitaltolk.com`,
and ask IT to add the CNAME record Render shows. Then set `BASE_URL=https://allhands.digitaltolk.com`.

## Good to know

- **Updates deploy themselves:** every push to `All-Hands-Directory` builds and deploys a new version.
- **Free plan memory is 512 MB.** Very large PowerPoint files (well over 100 MB) may fail to convert;
  upload them as PDF instead.
- **Moving later** (to Render's paid plan, Azure or Google Cloud Run) only means running the same
  Docker image with the same variables.
