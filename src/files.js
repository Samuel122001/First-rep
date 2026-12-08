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

const storage = require('./storage');

// Storage keys for the three files kept per deck.
const keys = (id) => ({ original: `${id}.bin`, pdf: `${id}.pdf`, thumb: `${id}.jpg` });

async function toPdf(src, kind, dest, workDir) {
  if (kind === 'pdf') { await fsp.copyFile(src, dest); return true; }
  try {
    const input = path.join(workDir, 'deck.pptx');
    await fsp.copyFile(src, input);
    await run('soffice', ['--headless', '--norestore', `-env:UserInstallation=file://${workDir}/profile`,
      '--convert-to', 'pdf', '--outdir', workDir, input], 300000);
    await fsp.copyFile(path.join(workDir, 'deck.pdf'), dest);
    return true;
  } catch (e) {
    console.warn('PDF conversion failed:', e.message);
    return false;
  }
}

/** Converts, thumbnails and indexes an uploaded deck, then stores the files. The source file is left in place. */
async function processDeck(srcFile, id, kind) {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'ah-deck-'));
  try {
    const pdf = path.join(work, 'preview.pdf');
    const hasPreview = await toPdf(srcFile, kind, pdf, work);
    let text = '', slides = null, hasThumb = false;
    if (hasPreview) {
      text = await run('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-'], 60000).catch(() => '');
      const info = await run('pdfinfo', [pdf], 30000).catch(() => '');
      const m = /^Pages:\s+(\d+)/m.exec(info);
      slides = m ? Number(m[1]) : null;
      hasThumb = await run('pdftoppm', ['-jpeg', '-jpegopt', 'quality=82', '-f', '1', '-l', '1', '-scale-to', '720', '-singlefile', pdf, path.join(work, 'thumb')], 60000)
        .then(() => true).catch(() => false);
    }
    const k = keys(id);
    await storage.put(k.original, srcFile, kind === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/pdf');
    if (hasPreview) await storage.put(k.pdf, pdf, 'application/pdf');
    if (hasThumb) await storage.put(k.thumb, path.join(work, 'thumb.jpg'), 'image/jpeg');
    return { text: text.replace(/\s+/g, ' ').trim().slice(0, 200000), slides, hasPreview, hasThumb };
  } catch (e) {
    await removeDeckFiles(id).catch(() => {});
    throw e;
  } finally { await fsp.rm(work, { recursive: true, force: true }); }
}

async function removeDeckFiles(id) {
  for (const k of Object.values(keys(id))) await storage.remove(k).catch(() => {});
}

// --- Month detection --------------------------------------------------------
const MONTHS = [
  ['january', 'januari', 'jan'], ['february', 'februari', 'feb'], ['march', 'mars', 'mar'],
  ['april', 'apr'], ['may', 'maj'], ['june', 'juni', 'jun'], ['july', 'juli', 'jul'],
  ['august', 'augusti', 'aug'], ['september', 'sept', 'sep'], ['october', 'oktober', 'oct', 'okt'],
  ['november', 'nov'], ['december', 'dec'],
];

function findMonth(raw, allowShortYear) {
  const s = String(raw || '').toLowerCase().replace(/[_\-.]+/g, ' ');
  const year = allowShortYear ? "'?(20\\d\\d|\\d\\d)" : '(20\\d\\d)';
  let best = null;
  for (let mi = 0; mi < 12; mi++) {
    for (const name of MONTHS[mi]) {
      const re = new RegExp(`\\b${name}\\b\\s*${year}\\b`, 'g');
      let m;
      while ((m = re.exec(s))) {
        const y = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
        if (y < 2015) continue; // e.g. "May 12" is a date, not 2012
        if (!best || m.index < best.index) best = { year: y, month: mi + 1, index: m.index };
      }
    }
  }
  if (best) return { year: best.year, month: best.month };
  const iso = /\b(20\d\d)[ /](0[1-9]|1[0-2])\b/.exec(s);
  return iso ? { year: Number(iso[1]), month: Number(iso[2]) } : null;
}

/**
 * Works out which All Hands a deck belongs to. The file name wins ("All_Hands_May_25.pdf"),
 * because the slides often mention other months (last month's figures, event dates).
 * In the slide text only four-digit years count, so dates like "May 12" are not read as 2012.
 */
function detectMonth(fileName, text) {
  const full = findMonth(fileName, true);
  if (full) return full;
  const body = String(text || '');
  // File name with only a month ("All_Hands_September.pdf"): take the year from the slides.
  const name = String(fileName || '').toLowerCase().replace(/[_\-.]+/g, ' ');
  const mi = MONTHS.findIndex((names) => names.slice(0, 2).some((n) => new RegExp(`\\b${n}\\b`).test(name)));
  if (mi >= 0) {
    const same = new RegExp(`\\b(?:${MONTHS[mi].join('|')})\\w*\\s*(20\\d\\d)\\b`, 'i').exec(body);
    if (same) return { year: Number(same[1]), month: mi + 1 };
    const counts = {};
    for (const m of body.matchAll(/\b(20[1-3]\d)\b/g)) counts[m[1]] = (counts[m[1]] || 0) + 1;
    const top = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
    if (top) return { year: Number(top[0]), month: mi + 1 };
  }
  return findMonth(body.slice(0, 4000), false);
}

module.exports = { sniffKind, sha256File, processDeck, removeDeckFiles, keys, detectMonth };
