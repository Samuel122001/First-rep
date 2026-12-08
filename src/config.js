'use strict';
const path = require('node:path');

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const list = (v, d) => (v ? v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : d);

const root = path.resolve(__dirname, '..');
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

  // entra = Microsoft Entra ID (Office 365) single sign-on. dev = e-mail-only login for local testing.
  authMode: process.env.AUTH_MODE || (isProd ? 'entra' : 'dev'),
  entra: {
    tenantId: process.env.ENTRA_TENANT_ID || '',
    clientId: process.env.ENTRA_CLIENT_ID || '',
    clientSecret: process.env.ENTRA_CLIENT_SECRET || '',
  },

  // E-mail addresses that become admins at first login (can delete content and manage roles).
  admins: list(process.env.ADMIN_EMAILS, []),

  // Recordings must point at one of these hosts (or a subdomain of them).
  recordingHosts: list(process.env.RECORDING_HOSTS, ['digitaltolk.sharepoint.com', 'digitaltolk-my.sharepoint.com']),

  sessionHours: Number(process.env.SESSION_HOURS || 8),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 250),
};

config.uploadDir = path.join(config.dataDir, 'files');
config.dbFile = path.join(config.dataDir, 'archive.db');

if (config.isProd && config.authMode === 'dev') {
  throw new Error('AUTH_MODE=dev is not allowed when NODE_ENV=production. Configure Microsoft Entra ID.');
}

module.exports = config;
