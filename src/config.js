'use strict';
const path = require('node:path');

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const list = (v, d) => (v ? v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : d);

const root = path.resolve(__dirname, '..');

// Load connection strings written by `neon deploy` / `neon env pull` (.env.local), then .env.
// Variables already set in the real environment always win; the files are never committed.
for (const f of ['.env.local', '.env']) {
  try { process.loadEnvFile(path.join(root, f)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
const isProd = process.env.NODE_ENV === 'production';

const config = {
  isProd,
  port: Number(process.env.PORT || 3000),
  // Render sets RENDER_EXTERNAL_URL automatically; BASE_URL wins (e.g. for a custom domain).
  baseUrl: (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
  trustProxy: process.env.TRUST_PROXY || (isProd ? '1' : false),

  dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'data')),
  publicDir: path.join(root, 'public'),

  // Only e-mail addresses on these domains may log in.
  allowedDomains: list(process.env.ALLOWED_EMAIL_DOMAINS, ['digitaltolk.com']),

  // "Skip login" button. Turn OFF once real login is in place.
  allowGuest: bool(process.env.ALLOW_GUEST, true),

  // email = one-time code sent to the work e-mail address (default).
  // entra = Microsoft Entra ID (Office 365) single sign-on.
  // dev   = e-mail-only login without any check, for local testing only.
  // none  = no sign-in yet: everyone uses "Skip sign-in" (read-only). Needs ALLOW_GUEST=true.
  authMode: process.env.AUTH_MODE || 'email',

  // Sending the sign-in codes (AUTH_MODE=email):
  //   graph   = Microsoft Graph, sends from MAIL_FROM's Microsoft 365 mailbox (recommended)
  //   smtp    = any SMTP server (e.g. smtp.office365.com)
  //   console = print the code in the server log (local testing only)
  mail: {
    transport: process.env.MAIL_TRANSPORT || (isProd ? '' : 'console'),
    from: process.env.MAIL_FROM || '',
    fromName: process.env.MAIL_FROM_NAME || 'DigitalTolk All Hands Archive',
    graph: {
      tenantId: process.env.GRAPH_TENANT_ID || process.env.ENTRA_TENANT_ID || '',
      clientId: process.env.GRAPH_CLIENT_ID || '',
      clientSecret: process.env.GRAPH_CLIENT_SECRET || '',
    },
    smtp: {
      host: process.env.SMTP_HOST || '',
      port: Number(process.env.SMTP_PORT || 587),
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
    },
  },
  codeMinutes: Number(process.env.LOGIN_CODE_MINUTES || 10),
  entra: {
    tenantId: process.env.ENTRA_TENANT_ID || '',
    clientId: process.env.ENTRA_CLIENT_ID || '',
    clientSecret: process.env.ENTRA_CLIENT_SECRET || '',
  },

  // E-mail addresses that become admins at first login (can delete content and manage roles).
  admins: list(process.env.ADMIN_EMAILS, []),

  // Recordings must point at one of these hosts (or a subdomain of them).
  recordingHosts: list(process.env.RECORDING_HOSTS, ['dtolk.sharepoint.com', 'dtolk-my.sharepoint.com']),

  // Production database (PostgreSQL connection string, e.g. from Neon or Supabase). Empty = local SQLite file.
  // Neon: DATABASE_URL is the pooled connection (used by the web app),
  // DATABASE_URL_UNPOOLED the direct one (used for schema setup and bulk imports).
  databaseUrl: process.env.DATABASE_URL || '',
  databaseUrlUnpooled: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '',

  // Production file storage (any S3-compatible bucket, e.g. Cloudflare R2). Empty = local folder.
  // Neon Object Storage provides the AWS-standard AWS_* variables (via `neon deploy` / `neon env pull`)
  // and the private bucket "decks" declared in neon.ts. S3_* overrides them for any other provider.
  s3: {
    bucket: process.env.S3_BUCKET || (process.env.AWS_ENDPOINT_URL_S3 ? 'decks' : ''),
    endpoint: process.env.S3_ENDPOINT || process.env.AWS_ENDPOINT_URL_S3 || '',
    region: process.env.S3_REGION || process.env.AWS_REGION || 'auto',
    accessKeyId: process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || '',
    prefix: process.env.S3_PREFIX || '',
    // Neon requires path-style addressing.
    forcePathStyle: bool(process.env.S3_FORCE_PATH_STYLE, !!process.env.AWS_ENDPOINT_URL_S3 && !process.env.S3_ENDPOINT),
  },

  sessionHours: Number(process.env.SESSION_HOURS || 8),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 250),
};


// In production, data must live in a real database and bucket: a container's own disk is wiped on every
// deploy or restart. Local storage is only accepted when DATA_DIR points at a persistent disk on purpose.
if (config.isProd && !process.env.DATA_DIR) {
  const missing = [!config.databaseUrl && 'DATABASE_URL', !config.s3.bucket && 'AWS_ENDPOINT_URL_S3 (or S3_BUCKET)'].filter(Boolean);
  if (missing.length) throw new Error(`Missing ${missing.join(' and ')}. Add the Neon values as environment variables (see docs/DEPLOY.md).`);
}

if (!['email', 'entra', 'dev', 'none'].includes(config.authMode)) throw new Error(`Unknown AUTH_MODE "${config.authMode}".`);
if (config.isProd && config.authMode === 'dev') {
  throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production. Use AUTH_MODE=email or entra.');
}
if (config.authMode === 'none' && !config.allowGuest) {
  throw new Error('AUTH_MODE=none needs ALLOW_GUEST=true – otherwise nobody could open the archive.');
}
if (config.isProd && !/^https:\/\//.test(config.baseUrl)) {
  console.warn(`WARNING: BASE_URL (${config.baseUrl}) is not https – secure cookies and the origin check will not work.`);
}
if (config.authMode === 'email') {
  const t = config.mail.transport;
  if (!['graph', 'smtp', 'console'].includes(t)) throw new Error('AUTH_MODE=email needs MAIL_TRANSPORT=graph, smtp or console.');
  if (config.isProd && t === 'console') throw new Error('MAIL_TRANSPORT=console is not allowed in production: codes would only be printed in the log.');
  if (t !== 'console' && !config.mail.from) throw new Error('Set MAIL_FROM (the address the sign-in codes are sent from).');
  if (config.isProd && !process.env.LOGIN_CODE_SECRET) console.warn('WARNING: LOGIN_CODE_SECRET is not set – a random one is used, so codes sent just before a restart stop working.');
}

module.exports = config;
