'use strict';
// Validation and processing of uploaded slide decks:
//  - checks the real file type from its bytes (not the name)
//  - converts PowerPoint to PDF (LibreOffice) so decks can be viewed in the browser
//  - makes a thumbnail of the cover slide and extracts the text for search
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const config = require('./config');

const run = (cmd, args, timeout = 180000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

async function sniffKind(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(8);
    await fh.read(buf, 0, 8, 0);
    if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
      // A zip: make sure it is a PowerPoint package and not some other zip.
      const list = await run('unzip', ['-Z1', file], 30000).catch(() => '');
      if (/^ppt\/presentation\.xml$/m.test(list) && /^\[Content_Types\]\.xml$/m.test(list)) return 'pptx';
    }
    return null;
  } finally { await fh.close(); }
}

async function sha256File(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

const paths = (id) => ({
  original: path.join(config.uploadDir, `${id}.bin`),
  pdf: path.join(config.uploadDir, `${id}.pdf`),
  thumb: path.join(config.uploadDir, `${id}.jpg`),
});

async function toPdf(src, kind, dest) {
  if (kind === 'pdf') { await fsp.copyFile(src, dest); return true; }
  const out = await fsp.mkdtemp(path.join(os.tmpdir(), 'ah-conv-'));
  try {
    const input = path.join(out, 'deck.pptx');
    await fsp.copyFile(src, input);
    await run('soffice', ['--headless', '--norestore', `-env:UserInstallation=file://${out}/profile`,
      '--convert-to', 'pdf', '--outdir', out, input], 300000);
    await fsp.copyFile(path.join(out, 'deck.pdf'), dest);
    return true;
  } catch (e) {
    console.warn('PDF conversion failed:', e.message);
    return false;
  } finally { await fsp.rm(out, { recursive: true, force: true }); }
}

async function processDeck(tmpFile, id, kind) {
  const p = paths(id);
  await fsp.rename(tmpFile, p.original).catch(async () => { await fsp.copyFile(tmpFile, p.original); await fsp.rm(tmpFile, { force: true }); });
  const hasPreview = await toPdf(p.original, kind, p.pdf);
  let text = '', slides = null, hasThumb = false;
  if (hasPreview) {
    text = await run('pdftotext', ['-layout', '-enc', 'UTF-8', p.pdf, '-'], 60000).catch(() => '');
    const info = await run('pdfinfo', [p.pdf], 30000).catch(() => '');
    const m = /^Pages:\s+(\d+)/m.exec(info);
    slides = m ? Number(m[1]) : null;
    const base = p.thumb.replace(/\.jpg$/, '');
    hasThumb = await run('pdftoppm', ['-jpeg', '-jpegopt', 'quality=82', '-f', '1', '-l', '1', '-scale-to', '720', '-singlefile', p.pdf, base], 60000)
      .then(() => true).catch(() => false);
  }
  return { text: text.replace(/\s+/g, ' ').trim().slice(0, 200000), slides, hasPreview, hasThumb };
}

async function removeDeckFiles(id) {
  for (const f of Object.values(paths(id))) await fsp.rm(f, { force: true });
}

// --- Month detection --------------------------------------------------------
const MONTHS = [
  ['january', 'januari', 'jan'], ['february', 'februari', 'feb'], ['march', 'mars', 'mar'],
  ['april', 'apr'], ['may', 'maj'], ['june', 'juni', 'jun'], ['july', 'juli', 'jul'],
  ['august', 'augusti', 'aug'], ['september', 'sept', 'sep'], ['october', 'oktober', 'oct', 'okt'],
  ['november', 'nov'], ['december', 'dec'],
];

/** Finds "<month> <year>" (English or Swedish) in a text. Returns {year, month} or null. */
function detectMonth(...texts) {
  for (const t of texts) {
    if (!t) continue;
    const s = String(t).toLowerCase().replace(/[_\-.]+/g, ' ');
    let best = null;
    for (let mi = 0; mi < 12; mi++) {
      for (const name of MONTHS[mi]) {
        const re = new RegExp(`\\b${name}\\b\\s*'?(20\\d\\d|\\d\\d)\\b`, 'g');
        let m;
        while ((m = re.exec(s))) {
          const y = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
          if (!best || m.index < best.index) best = { year: y, month: mi + 1, index: m.index };
        }
      }
    }
    if (best) return { year: best.year, month: best.month };
    const iso = /\b(20\d\d)[ /](0[1-9]|1[0-2])\b/.exec(s);
    if (iso) return { year: Number(iso[1]), month: Number(iso[2]) };
  }
  return null;
}

module.exports = { sniffKind, sha256File, processDeck, removeDeckFiles, paths, detectMonth };
