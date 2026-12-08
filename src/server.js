'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const multer = require('multer');

const config = require('./config');
const { db, ready, audit, getOrCreateEdition } = require('./db');
const storage = require('./storage');
const auth = require('./auth');
const files = require('./files');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'"],
      'frame-src': ["'self'"],
      'frame-ancestors': ["'none'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'self'", 'https://login.microsoftonline.com'],
      ...(config.isProd ? { 'upgrade-insecure-requests': [] } : {}),
    },
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'no-referrer' },
  strictTransportSecurity: config.isProd ? { maxAge: 63072000, includeSubDomains: true } : false,
}));
app.use((req, res, next) => {
  // Keep the archive out of search engines and AI crawlers.
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  next();
});

// ---------------------------------------------------------------------------
// Anti-scraping: block obvious automated clients and rate-limit everyone.
// ---------------------------------------------------------------------------
const BOT_UA = /(bot|crawl|spider|slurp|scrapy|python-requests|python-urllib|aiohttp|httpx|curl|wget|libwww|go-http-client|java\/|okhttp|axios|node-fetch|undici|phantomjs|headlesschrome|puppeteer|playwright|selenium|httrack|gptbot|ccbot|claudebot|anthropic-ai|bytespider|perplexity|semrush|ahrefs|mj12)/i;
app.use((req, res, next) => {
  const ua = req.headers['user-agent'] || '';
  if (req.path === '/robots.txt' || req.path === '/healthz') return next();
  if (!ua || ua.length < 20 || BOT_UA.test(ua)) return res.status(403).type('text').send('Forbidden');
  next();
});

const limit = (windowMin, max) => rateLimit({
  windowMs: windowMin * 60 * 1000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many requests – please wait a moment and try again.' },
});
app.use(limit(15, 900));
const apiLimiter = limit(15, 400);
const fileLimiter = limit(15, 150);
const authLimiter = limit(15, 20);
const writeLimiter = limit(60, 60);

app.get('/robots.txt', (_req, res) => res.type('text').send('User-agent: *\nDisallow: /\n'));
app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.use(express.json({ limit: '20kb' }));
app.use(auth.loadSession);
app.use(auth.csrf);
auth.mountAuthRoutes(app, authLimiter);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const newId = () => crypto.randomBytes(12).toString('base64url');
const cleanText = (s, max = 200) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function parseYearMonth(body) {
  const year = Number(body.year), month = Number(body.month);
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

function validRecordingUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!config.recordingHosts.some((h) => host === h || host.endsWith(`.${h}`))) return null;
  return u.toString().slice(0, 2000);
}

const canModify = (user, ownerEmail) => user && (user.role === 'admin' || user.email === ownerEmail);
const noStore = (_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); };

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
app.use('/api', apiLimiter, noStore);

app.get('/api/me', (req, res) => {
  res.json({
    user: req.user,
    guest: !!req.session && !req.user,
    csrf: req.session?.csrf || null,
    allowGuest: config.allowGuest,
    authMode: config.authMode,
    allowedDomains: config.allowedDomains,
    recordingHosts: config.recordingHosts,
    maxUploadMb: config.maxUploadMb,
  });
});

app.get('/api/editions', auth.requireViewer, async (req, res) => {
  const editions = (await db.all('SELECT id, year, month, note FROM editions ORDER BY year DESC, month DESC'));
  const decks = (await db.all(`SELECT id, edition_id, title, original_name, kind, size, slide_count, has_preview, has_thumb, uploaded_by, created_at
                            FROM decks ORDER BY created_at`));
  const recs = (await db.all('SELECT id, edition_id, title, url, added_by, created_at FROM recordings ORDER BY created_at'));
  const byId = new Map(editions.map((e) => [e.id, { ...e, label: `${MONTH_NAMES[e.month - 1]} ${e.year}`, decks: [], recordings: [] }]));
  for (const d of decks) {
    const e = byId.get(d.edition_id);
    if (e) e.decks.push({ ...d, edition_id: undefined, canEdit: canModify(req.user, d.uploaded_by), uploaded_by: req.user ? d.uploaded_by : undefined });
  }
  for (const r of recs) {
    const e = byId.get(r.edition_id);
    if (e) e.recordings.push({ ...r, edition_id: undefined, canEdit: canModify(req.user, r.added_by), added_by: req.user ? r.added_by : undefined });
  }
  res.json({ editions: [...byId.values()].filter((e) => e.decks.length || e.recordings.length) });
});

// Full-text search inside the slides.
app.get('/api/search', auth.requireViewer, async (req, res) => {
  const q = cleanText(req.query.q, 80).toLowerCase();
  if (q.length < 2) return res.json({ hits: [] });
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = (await db.all(`SELECT d.id, d.title, d.search_text, e.year, e.month FROM decks d JOIN editions e ON e.id = d.edition_id
                           WHERE lower(d.search_text) LIKE ? ESCAPE '\\' OR lower(d.title) LIKE ? ESCAPE '\\'
                           ORDER BY e.year DESC, e.month DESC LIMIT 30`, like, like));
  res.json({
    hits: rows.map((r) => {
      const t = r.search_text, i = t.toLowerCase().indexOf(q);
      const snippet = i < 0 ? '' : `${i > 60 ? '…' : ''}${t.slice(Math.max(0, i - 60), i + q.length + 80)}…`;
      return { deckId: r.id, title: r.title, year: r.year, month: r.month, snippet };
    }),
  });
});

const INCOMING = path.join(require('node:os').tmpdir(), 'ah-incoming');
fs.mkdirSync(INCOMING, { recursive: true, mode: 0o700 });
// Uploads go to a private temp folder first and are only kept after validation.
const upload = multer({
  dest: INCOMING,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 10, fieldSize: 2000 },
  fileFilter: (_req, file, cb) => cb(null, /\.(pdf|pptx)$/i.test(file.originalname)),
});


app.post('/api/decks', writeLimiter, auth.requireEditor, (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `The file is larger than ${config.maxUploadMb} MB.` : 'The upload failed.' });
    next();
  });
}, async (req, res) => {
  const tmp = req.file?.path;
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose a PDF or PowerPoint file (.pdf / .pptx).' });
    const kind = await files.sniffKind(tmp);
    if (!kind) return res.status(400).json({ error: 'The file is not a valid PDF or PowerPoint (.pptx) file.' });
    const sha = await files.sha256File(tmp);
    const dup = (await db.get('SELECT d.title, e.year, e.month FROM decks d JOIN editions e ON e.id = d.edition_id WHERE sha256 = ?', sha));
    if (dup) return res.status(409).json({ error: `This presentation is already in the archive (${MONTH_NAMES[dup.month - 1]} ${dup.year}).` });

    const originalName = cleanText(Buffer.from(req.file.originalname, 'latin1').toString('utf8'), 180);
    const id = newId();
    const info = await files.processDeck(tmp, id, kind);
    let ym = parseYearMonth(req.body);
    const detected = files.detectMonth(info.text.slice(0, 4000), originalName);
    if (!ym) ym = detected;
    if (!ym) {
      await files.removeDeckFiles(id);
      return res.status(422).json({ error: 'Could not tell which month this presentation is from. Please choose the month.', needMonth: true });
    }
    const edition = await getOrCreateEdition(ym.year, ym.month);
    const title = cleanText(req.body.title, 140) || `All Hands ${MONTH_NAMES[ym.month - 1]} ${ym.year}`;
    (await db.run(`INSERT INTO decks (id, edition_id, title, original_name, kind, size, sha256, slide_count, has_preview, has_thumb, search_text, uploaded_by)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, edition.id, title, originalName, kind, req.file.size, sha, info.slides, info.hasPreview ? 1 : 0, info.hasThumb ? 1 : 0, info.text, req.user.email));
    await audit(req.user.email, 'deck_add', `${id} ${ym.year}-${ym.month}`, req.ip);
    res.status(201).json({ ok: true, id, year: ym.year, month: ym.month, detected: !parseYearMonth(req.body) });
  } catch (e) {
    console.error('Upload failed:', e);
    res.status(500).json({ error: 'Something went wrong while saving the file.' });
  } finally {
    if (tmp) fsp.rm(tmp, { force: true }).catch(() => {});
  }
});

app.patch('/api/decks/:id', writeLimiter, auth.requireEditor, async (req, res) => {
  const deck = (await db.get('SELECT * FROM decks WHERE id = ?', String(req.params.id)));
  if (!deck) return res.status(404).json({ error: 'Not found.' });
  if (!canModify(req.user, deck.uploaded_by)) return res.status(403).json({ error: 'Only the uploader or an admin can change this.' });
  const ym = parseYearMonth(req.body);
  const title = cleanText(req.body.title, 140);
  const editionId = ym ? (await getOrCreateEdition(ym.year, ym.month)).id : deck.edition_id;
  (await db.run('UPDATE decks SET title = ?, edition_id = ? WHERE id = ?', title || deck.title, editionId, deck.id));
  await audit(req.user.email, 'deck_edit', deck.id, req.ip);
  res.json({ ok: true });
});

app.delete('/api/decks/:id', writeLimiter, auth.requireEditor, async (req, res) => {
  const deck = (await db.get('SELECT * FROM decks WHERE id = ?', String(req.params.id)));
  if (!deck) return res.status(404).json({ error: 'Not found.' });
  if (!canModify(req.user, deck.uploaded_by)) return res.status(403).json({ error: 'Only the uploader or an admin can delete this.' });
  (await db.run('DELETE FROM decks WHERE id = ?', deck.id));
  await files.removeDeckFiles(deck.id);
  await audit(req.user.email, 'deck_delete', `${deck.id} ${deck.title}`, req.ip);
  res.json({ ok: true });
});

app.post('/api/recordings', writeLimiter, auth.requireEditor, async (req, res) => {
  const ym = parseYearMonth(req.body || {});
  if (!ym) return res.status(400).json({ error: 'Choose a year and month.' });
  const url = validRecordingUrl(req.body.url);
  if (!url) return res.status(400).json({ error: `The link must be an https link to ${config.recordingHosts.join(' / ')}.` });
  if ((await db.get('SELECT 1 FROM recordings WHERE url = ?', url))) return res.status(409).json({ error: 'This link is already in the archive.' });
  const edition = await getOrCreateEdition(ym.year, ym.month);
  const id = newId();
  const title = cleanText(req.body.title, 140) || `Recording – All Hands ${MONTH_NAMES[ym.month - 1]} ${ym.year}`;
  (await db.run('INSERT INTO recordings (id, edition_id, title, url, added_by) VALUES (?,?,?,?,?)', id, edition.id, title, url, req.user.email));
  await audit(req.user.email, 'recording_add', `${id} ${ym.year}-${ym.month}`, req.ip);
  res.status(201).json({ ok: true, id });
});

app.delete('/api/recordings/:id', writeLimiter, auth.requireEditor, async (req, res) => {
  const rec = (await db.get('SELECT * FROM recordings WHERE id = ?', String(req.params.id)));
  if (!rec) return res.status(404).json({ error: 'Not found.' });
  if (!canModify(req.user, rec.added_by)) return res.status(403).json({ error: 'Only the person who added it or an admin can delete this.' });
  (await db.run('DELETE FROM recordings WHERE id = ?', rec.id));
  await audit(req.user.email, 'recording_delete', `${rec.id} ${rec.title}`, req.ip);
  res.json({ ok: true });
});

app.get('/api/audit', auth.requireAdmin, async (_req, res) => {
  res.json({ entries: (await db.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300')) });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown address.' }));

// ---------------------------------------------------------------------------
// Files – never served statically; every request is checked.
// ---------------------------------------------------------------------------
function sendDeckFile(variant) {
  return async (req, res) => {
    const id = String(req.params.id);
    if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return res.status(404).end();
    const deck = (await db.get('SELECT d.*, e.year, e.month FROM decks d JOIN editions e ON e.id = d.edition_id WHERE d.id = ?', id));
    if (!deck) return res.status(404).end();
    const k = files.keys(id);
    const safeName = (ext) => `DigitalTolk All Hands ${deck.year}-${String(deck.month).padStart(2, '0')} – ${deck.title}`.replace(/[^\p{L}\p{N} ._–-]/gu, '').slice(0, 150) + ext;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (variant === 'thumb') {
      if (!deck.has_thumb) return res.status(404).end();
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.type('image/jpeg');
      return storage.send(k.thumb, res);
    }
    if (variant === 'view') {
      if (!deck.has_preview) return res.status(404).end();
      // Allow our own page to frame the PDF viewer.
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(safeName('.pdf'))}`);
      res.type('application/pdf');
      return storage.send(k.pdf, res);
    }
    await audit(req.user?.email || 'guest', 'deck_download', id, req.ip);
    const ext = deck.kind === 'pptx' ? '.pptx' : '.pdf';
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName(ext))}`);
    res.type(deck.kind === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/pdf');
    return storage.send(k.original, res);
  };
}
app.get('/files/:id/thumb', fileLimiter, auth.requireViewer, sendDeckFile('thumb'));
app.get('/files/:id/view', fileLimiter, auth.requireViewer, sendDeckFile('view'));
app.get('/files/:id/download', fileLimiter, auth.requireViewer, sendDeckFile('download'));

// ---------------------------------------------------------------------------
// Front-end
// ---------------------------------------------------------------------------
app.use(express.static(config.publicDir, { index: 'index.html', dotfiles: 'deny', maxAge: config.isProd ? '1h' : 0 }));
app.use((_req, res) => res.status(404).type('text').send('Not found'));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal error.' });
});

if (require.main === module) {
  ready.then(() => app.listen(config.port, () => {
    console.log(`All Hands Archive running at ${config.baseUrl} (sign-in: ${config.authMode}, guest access: ${config.allowGuest ? 'on' : 'off'}, database: ${db.dialect}, files: ${storage.kind})`);
  })).catch((e) => { console.error('Could not connect to the database:', e.message); process.exit(1); });
}

module.exports = app;
