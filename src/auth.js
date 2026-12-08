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

const PRE_SESSION_PATHS = new Set(['/auth/guest', '/auth/dev-login', '/auth/email/start', '/auth/email/verify']);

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

  if (config.authMode === 'none') return; // guest access only, no sign-in routes
  if (config.authMode === 'email') { mountEmailCodeRoutes(app, limiter); return; }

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

// --- One-time code by e-mail -------------------------------------------------
// Proves that the person controls the address: a 6-digit code is mailed to it and must be entered
// within LOGIN_CODE_MINUTES. Only a keyed hash of the code is stored; 5 wrong tries burn the code;
// at most 5 codes per address per hour, 30 s apart (plus the per-IP limiter on the routes).
const CODE_KEY = process.env.LOGIN_CODE_SECRET || crypto.randomBytes(32).toString('hex');
const MAX_TRIES = 5, MAX_SENDS_PER_HOUR = 5, RESEND_GAP_MS = 30 * 1000;
const codeHash = (email, code) => crypto.createHmac('sha256', CODE_KEY).update(`${email}:${code}`).digest('hex');
const nameFromEmail = (email) => email.split('@')[0].split(/[._-]+/).filter(Boolean)
  .map((p) => p[0].toUpperCase() + p.slice(1)).join(' ');

function mountEmailCodeRoutes(app, limiter) {
  const { sendLoginCode } = require('./mailer');
  const domains = () => config.allowedDomains.map((d) => '@' + d).join(' / ');

  app.post('/auth/email/start', limiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!emailAllowed(email)) return res.status(403).json({ error: `Only ${domains()} addresses can sign in.` });
    const now = Date.now();
    const row = await db.get('SELECT * FROM login_codes WHERE email = ?', email);
    if (row && now - row.last_sent < RESEND_GAP_MS) {
      return res.status(429).json({ error: 'A code was just sent. Please wait half a minute before asking for a new one.' });
    }
    const inWindow = row && now - row.window_start < 3600 * 1000;
    if (inWindow && row.sent_count >= MAX_SENDS_PER_HOUR) {
      await audit(email, 'login_code_throttled', '', req.ip);
      return res.status(429).json({ error: 'Too many codes requested for this address. Please try again in an hour.' });
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await db.run(`INSERT INTO login_codes (email, code_hash, expires_at, attempts, sent_count, window_start, last_sent)
                  VALUES (?,?,?,0,?,?,?)
                  ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at,
                    attempts = 0, sent_count = excluded.sent_count, window_start = excluded.window_start, last_sent = excluded.last_sent`,
    email, codeHash(email, code), now + config.codeMinutes * 60 * 1000,
    inWindow ? row.sent_count + 1 : 1, inWindow ? row.window_start : now, now);
    try {
      await sendLoginCode(email, code);
    } catch (e) {
      console.error('Sending the sign-in code failed:', e.message);
      await db.run('DELETE FROM login_codes WHERE email = ?', email);
      return res.status(502).json({ error: 'The sign-in code could not be sent. Please try again later.' });
    }
    await audit(email, 'login_code_sent', '', req.ip);
    res.json({ ok: true, minutes: config.codeMinutes });
  });

  app.post('/auth/email/verify', limiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').replace(/\s+/g, '');
    if (!emailAllowed(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the 6-digit code from the e-mail.' });
    const row = await db.get('SELECT * FROM login_codes WHERE email = ?', email);
    if (!row || row.expires_at < Date.now() || row.attempts >= MAX_TRIES) {
      if (row) await db.run('DELETE FROM login_codes WHERE email = ? AND sent_count = ?', email, row.sent_count).catch(() => {});
      return res.status(400).json({ error: 'The code has expired or is no longer valid. Request a new one.', expired: true });
    }
    const ok = crypto.timingSafeEqual(Buffer.from(codeHash(email, code)), Buffer.from(row.code_hash));
    if (!ok) {
      await db.run('UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?', email);
      await audit(email, 'login_code_wrong', '', req.ip);
      const left = MAX_TRIES - row.attempts - 1;
      return res.status(400).json({ error: left > 0 ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Wrong code. Request a new one.', expired: left <= 0 });
    }
    // One use only: delete before creating the session.
    const del = await db.run('DELETE FROM login_codes WHERE email = ? AND code_hash = ?', email, row.code_hash);
    if (!del.changes) return res.status(400).json({ error: 'The code has already been used. Request a new one.', expired: true });
    const existing = await db.get('SELECT name FROM users WHERE email = ?', email);
    await upsertUser(email, existing?.name || nameFromEmail(email));
    await destroySession(req, res);
    await createSession(res, email);
    await audit(email, 'login', 'email_code', req.ip);
    res.json({ ok: true });
  });
}

setInterval(() => db.run('DELETE FROM login_codes WHERE expires_at < ? AND window_start < ?', Date.now(), Date.now() - 3600 * 1000).catch(() => {}), 3600 * 1000).unref();

module.exports = {
  loadSession, csrf, mountAuthRoutes, emailAllowed,
  requireViewer, requireUser, requireEditor, requireAdmin,
};
