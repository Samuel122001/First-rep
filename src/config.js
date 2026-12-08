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
  baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,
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


if (config.isProd && !config.databaseUrl) {
  console.warn('WARNING: DATABASE_URL is not set – data is stored in a local SQLite file. Make sure DATA_DIR is on persistent storage.');
}
if (config.isProd && !config.s3.bucket) {
  console.warn('WARNING: S3_BUCKET is not set – files are stored on local disk. Make sure DATA_DIR is on persistent storage.');
}

if (!['email', 'entra', 'dev'].includes(config.authMode)) throw new Error(`Unknown AUTH_MODE "${config.authMode}".`);
if (config.isProd && config.authMode === 'dev') {
  throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production. Use AUTH_MODE=email or entra.');
}
if (config.authMode === 'email') {
  const t = config.mail.transport;
  if (!['graph', 'smtp', 'console'].includes(t)) throw new Error('AUTH_MODE=email needs MAIL_TRANSPORT=graph, smtp or console.');
  if (config.isProd && t === 'console') throw new Error('MAIL_TRANSPORT=console is not allowed in production: codes would only be printed in the log.');
  if (t !== 'console' && !config.mail.from) throw new Error('Set MAIL_FROM (the address the sign-in codes are sent from).');
}

module.exports = config;
