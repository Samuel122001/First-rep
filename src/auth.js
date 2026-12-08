'use strict';
const crypto = require('node:crypto');
const config = require('./config');
const { db, audit } = require('./db');

const COOKIE = config.isProd ? '__Host-ah_sid' : 'ah_sid';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');

function emailAllowed(email) {
  if (typeof email !== 'string') return false;
  const e = email.trim().toLowerCase();
  if (e.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e)) return false;
  const domain = e.split('@')[1];
  return config.allowedDomains.includes(domain);
}

function cookieOptions(maxAgeMs) {
  return { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/', maxAge: maxAgeMs };
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

async function createSession(res, email /* null = guest */) {
  const sid = token();
  const now = Date.now();
  const ttl = config.sessionHours * 3600 * 1000;
  (await db.run('INSERT INTO sessions (id_hash, email, csrf, expires_at, created_at) VALUES (?,?,?,?,?)', sha256(sid), email, token(), now + ttl, now));
  res.cookie(COOKIE, sid, cookieOptions(ttl));
}

async function destroySession(req, res) {
  const sid = readCookie(req, COOKIE);
  if (sid) (await db.run('DELETE FROM sessions WHERE id_hash = ?', sha256(sid)));
  res.clearCookie(COOKIE, { path: '/' });
}

// Attach req.session / req.user on every request.
async function loadSession(req, _res, next) {
  req.session = null;
  req.user = null;
  const sid = readCookie(req, COOKIE);
  if (sid && sid.length < 100) {
    const s = (await db.get('SELECT * FROM sessions WHERE id_hash = ?', sha256(sid)));
    if (s && s.expires_at > Date.now()) {
      req.session = s;
      if (s.email) {
        req.user = (await db.get('SELECT email, name, role FROM users WHERE email = ?', s.email)) || null;
        if (!req.user) req.session = null; // user removed
      } else if (!config.allowGuest) {
        req.session = null; // guest sessions die when guest access is turned off
      }
    }
  }
  next();
}

async function upsertUser(email, name) {
  email = email.toLowerCase();
  const role = config.admins.includes(email) ? 'admin' : 'editor';
  (await db.run(`INSERT INTO users (email, name, role, last_login) VALUES (?,?,?,?)
              ON CONFLICT(email) DO UPDATE SET name = excluded.name, last_login = excluded.last_login,
              role = CASE WHEN users.role = 'admin' OR excluded.role = 'admin' THEN 'admin' ELSE users.role END`, email, name || '', role, new Date().toISOString().slice(0, 19).replace('T', ' ')));
}

// --- guards ---------------------------------------------------------------
const requireViewer = (req, res, next) =>
  req.session ? next() : res.status(401).json({ error: 'Please sign in to view the archive.' });

const requireUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'You must be signed in with your DigitalTolk account.' });

const requireEditor = (req, res, next) =>
  req.user && (req.user.role === 'editor' || req.user.role === 'admin')
    ? next() : res.status(403).json({ error: 'You are not allowed to add material.' });

const requireAdmin = (req, res, next) =>
  req.user && req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Administrators only.' });

const PRE_SESSION_PATHS = new Set(['/auth/guest', '/auth/dev-login']);

// CSRF protection: every state-changing request must carry the session's CSRF token
// in a header, and come from our own origin.
function csrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const ownOrigin = new URL(config.baseUrl).origin;
  if (origin && origin !== ownOrigin) return res.status(403).json({ error: 'Invalid origin.' });
  // Starting a session: no token exists yet, so require the browser's Origin header instead.
  if (PRE_SESSION_PATHS.has(req.path)) {
    return origin === ownOrigin ? next() : res.status(403).json({ error: 'Invalid origin.' });
  }
  const t = req.headers['x-csrf-token'];
  if (!req.session || typeof t !== 'string' || t.length !== req.session.csrf.length ||
      !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(req.session.csrf))) {
    return res.status(403).json({ error: 'Your session has expired. Please reload the page.' });
  }
  next();
}

setInterval(() => db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now()).catch(() => {}), 3600 * 1000).unref();

// --- Microsoft Entra ID (OpenID Connect, authorization code + PKCE) ----------
let entraClient = null;
async function getEntraClient() {
  if (entraClient) return entraClient;
  const { Issuer } = require('openid-client');
  const { tenantId, clientId, clientSecret } = config.entra;
  if (!tenantId || !clientId || !clientSecret) throw new Error('Entra ID is not configured (ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET).');
  const issuer = await Issuer.discover(`https://login.microsoftonline.com/${tenantId}/v2.0`);
  entraClient = new issuer.Client({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uris: [`${config.baseUrl}/auth/callback`],
    response_types: ['code'],
  });
  return entraClient;
}

function mountAuthRoutes(app, limiter) {
  const { generators } = require('openid-client');

  app.post('/auth/guest', limiter, async (req, res) => {
    if (!config.allowGuest) return res.status(403).json({ error: 'Guest access is turned off.' });
    await createSession(res, null);
    await audit('guest', 'guest_session', '', req.ip);
    res.json({ ok: true });
  });

  app.post('/auth/logout', async (req, res) => {
    if (req.user) audit(req.user.email, 'logout', '', req.ip);
    await destroySession(req, res);
    res.json({ ok: true });
  });

  if (config.authMode === 'dev') {
    // Local testing only – refused in production by config.js.
    app.post('/auth/dev-login', limiter, async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!emailAllowed(email)) return res.status(403).json({ error: `Only ${config.allowedDomains.map((d) => '@' + d).join(' / ')} addresses can sign in.` });
      await upsertUser(email, email.split('@')[0]);
      await destroySession(req, res);
      await createSession(res, email);
      await audit(email, 'login_dev', '', req.ip);
      res.json({ ok: true });
    });
    return;
  }

  app.get('/auth/login', limiter, async (req, res, next) => {
    try {
      const client = await getEntraClient();
      const state = generators.state(), nonce = generators.nonce(), verifier = generators.codeVerifier();
      const tmp = { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/auth', maxAge: 10 * 60 * 1000 };
      res.cookie('ah_oidc', JSON.stringify({ state, nonce, verifier }), tmp);
      res.redirect(client.authorizationUrl({
        scope: 'openid email profile',
        state, nonce,
        code_challenge: generators.codeChallenge(verifier),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }));
    } catch (e) { next(e); }
  });

  app.get('/auth/callback', limiter, async (req, res) => {
    try {
      const raw = readCookie(req, 'ah_oidc');
      res.clearCookie('ah_oidc', { path: '/auth' });
      if (!raw) throw new Error('missing state');
      const { state, nonce, verifier } = JSON.parse(raw);
      const client = await getEntraClient();
      const tokens = await client.callback(`${config.baseUrl}/auth/callback`, client.callbackParams(req),
        { state, nonce, code_verifier: verifier });
      const claims = tokens.claims();
      if (claims.tid !== config.entra.tenantId) throw new Error('wrong tenant');
      const email = String(claims.email || claims.preferred_username || '').toLowerCase();
      if (!emailAllowed(email)) {
        await audit(email || 'unknown', 'login_denied_domain', '', req.ip);
        return res.redirect('/?error=domain');
      }
      await upsertUser(email, claims.name);
      await destroySession(req, res);
      await createSession(res, email);
      await audit(email, 'login', '', req.ip);
      res.redirect('/');
    } catch (e) {
      console.error('Login failed:', e.message);
      res.redirect('/?error=login');
    }
  });
}

module.exports = {
  loadSession, csrf, mountAuthRoutes, emailAllowed,
  requireViewer, requireUser, requireEditor, requireAdmin,
};
