#!/usr/bin/env node
'use strict';
/*
 * Bulk import of old All Hands decks (and optionally recording links).
 *
 *   node scripts/import.js <folder-or-zip> [--dry-run] [--exclude "new all hands format"]
 *                          [--recordings recordings.csv] [--by you@digitaltolk.com]
 *
 * The month of each deck is read from the slides (e.g. "All Hands · November 2026"),
 * falling back to the file name. Files whose month cannot be found are listed and skipped.
 *
 * recordings.csv: one line per recording:  2026-11,https://digitaltolk.sharepoint.com/...,Optional title
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const flag = (name) => { const i = args.indexOf(name); if (i >= 0) args.splice(i, 1); return i >= 0; };
const dryRun = flag('--dry-run');
const exclude = (opt('--exclude', 'new all hands format') || '').toLowerCase();
const recordingsCsv = opt('--recordings');
const by = opt('--by', 'import');
const source = args[0];

process.env.AH_DB_DIRECT = '1'; // bulk import: use Neon's direct (unpooled) connection
const config = require('../src/config');
const { db, ready, audit, getOrCreateEdition } = require('../src/db');
const files = require('../src/files');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

async function walk(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.name.startsWith('__MACOSX') || e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...await walk(p));
    else if (/\.(pptx|pdf)$/i.test(e.name)) out.push(p);
  }
  return out;
}

async function main() {
  await ready;
  let tmpDir = null, dir = source;
  if (source && /\.zip$/i.test(source)) {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ah-import-'));
    execFileSync('unzip', ['-q', '-o', source, '-d', tmpDir]);
    dir = tmpDir;
  }
  const decks = source ? await walk(dir) : [];
  const report = { added: [], skipped: [], failed: [] };

  for (const file of decks.sort()) {
    const name = path.basename(file);
    if (exclude && name.toLowerCase().replace(/[_\-.\s]+/g, ' ').includes(exclude.replace(/[_\-.\s]+/g, ' '))) { report.skipped.push(`${name} (excluded)`); continue; }
    const kind = await files.sniffKind(file);
    if (!kind) { report.skipped.push(`${name} (not a valid pptx/pdf)`); continue; }
    const sha = await files.sha256File(file);
    if ((await db.get('SELECT 1 FROM decks WHERE sha256 = ?', sha))) { report.skipped.push(`${name} (already in archive)`); continue; }

    const id = crypto.randomBytes(12).toString('base64url');
    try {
      const info = await files.processDeck(file, id, kind);
      const ym = files.detectMonth(name, info.text);
      if (!ym) { await files.removeDeckFiles(id); report.failed.push(`${name} – no month found`); continue; }
      const label = `${MONTHS[ym.month - 1]} ${ym.year}`;
      if (dryRun) { await files.removeDeckFiles(id); report.added.push(`${label}  ←  ${name}`); continue; }
      const ed = await getOrCreateEdition(ym.year, ym.month);
      (await db.run(`INSERT INTO decks (id, edition_id, title, original_name, kind, size, sha256, slide_count, has_preview, has_thumb, search_text, uploaded_by)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, ed.id, `All Hands ${label}`, name, kind, fs.statSync(file).size, sha, info.slides, info.hasPreview ? 1 : 0, info.hasThumb ? 1 : 0, info.text, by));
      await audit(by, 'deck_import', `${id} ${name}`);
      report.added.push(`${label}  ←  ${name}${info.hasPreview ? '' : '  (no preview)'}`);
    } catch (e) {
      await files.removeDeckFiles(id);
      report.failed.push(`${name} – ${e.message}`);
    }
  }

  if (recordingsCsv) {
    for (const line of fs.readFileSync(recordingsCsv, 'utf8').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [ym, url, ...rest] = line.split(',');
      const m = /^(\d{4})-(\d{1,2})$/.exec((ym || '').trim());
      let u; try { u = new URL((url || '').trim()); } catch { /* invalid */ }
      const okHost = u && u.protocol === 'https:' && config.recordingHosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
      if (!m || !okHost) { report.failed.push(`Recording: invalid line "${line.slice(0, 80)}"`); continue; }
      if ((await db.get('SELECT 1 FROM recordings WHERE url = ?', u.toString()))) { report.skipped.push(`Recording ${ym} (already in archive)`); continue; }
      const label = `${MONTHS[+m[2] - 1]} ${m[1]}`;
      if (!dryRun) {
        const ed = await getOrCreateEdition(+m[1], +m[2]);
        const title = rest.join(',').trim() || `Recording – All Hands ${label}`;
        (await db.run('INSERT INTO recordings (id, edition_id, title, url, added_by) VALUES (?,?,?,?,?)', crypto.randomBytes(12).toString('base64url'), ed.id, title, u.toString(), by));
      }
      report.added.push(`${label}  ←  recording`);
    }
  }

  if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true });
  console.log(`\n${dryRun ? 'DRY RUN – nothing was saved\n' : ''}Added (${report.added.length}):`);
  report.added.forEach((x) => console.log(`  ✓ ${x}`));
  if (report.skipped.length) { console.log(`\nSkipped (${report.skipped.length}):`); report.skipped.forEach((x) => console.log(`  – ${x}`)); }
  if (report.failed.length) { console.log(`\nCould not import (${report.failed.length}):`); report.failed.forEach((x) => console.log(`  ✗ ${x}`)); }
  await db.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
