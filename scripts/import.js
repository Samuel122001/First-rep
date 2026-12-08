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

const config = require('../src/config');
const { db, audit, getOrCreateEdition } = require('../src/db');
const files = require('../src/files');
const MONTHS = ['Januari', 'Februari', 'Mars', 'April', 'Maj', 'Juni', 'Juli', 'Augusti', 'September', 'Oktober', 'November', 'December'];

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
    if (exclude && name.toLowerCase().includes(exclude)) { report.skipped.push(`${name} (exkluderad)`); continue; }
    const kind = await files.sniffKind(file);
    if (!kind) { report.skipped.push(`${name} (inte en giltig pptx/pdf)`); continue; }
    const sha = await files.sha256File(file);
    if (db.prepare('SELECT 1 FROM decks WHERE sha256 = ?').get(sha)) { report.skipped.push(`${name} (finns redan)`); continue; }

    const id = crypto.randomBytes(12).toString('base64url');
    const work = path.join(config.dataDir, 'incoming', `${id}.tmp`);
    await fsp.copyFile(file, work);
    try {
      const info = await files.processDeck(work, id, kind);
      const ym = files.detectMonth(info.text.slice(0, 4000), name);
      if (!ym) { await files.removeDeckFiles(id); report.failed.push(`${name} – hittade ingen månad`); continue; }
      const label = `${MONTHS[ym.month - 1]} ${ym.year}`;
      if (dryRun) { await files.removeDeckFiles(id); report.added.push(`${label}  ←  ${name}`); continue; }
      const ed = getOrCreateEdition(ym.year, ym.month);
      db.prepare(`INSERT INTO decks (id, edition_id, title, original_name, kind, size, sha256, slide_count, has_preview, has_thumb, search_text, uploaded_by)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, ed.id, `All Hands ${label}`, name, kind, fs.statSync(file).size, sha, info.slides, info.hasPreview ? 1 : 0, info.hasThumb ? 1 : 0, info.text, by);
      audit(by, 'deck_import', `${id} ${name}`);
      report.added.push(`${label}  ←  ${name}${info.hasPreview ? '' : '  (ingen förhandsvisning)'}`);
    } catch (e) {
      await files.removeDeckFiles(id);
      report.failed.push(`${name} – ${e.message}`);
    } finally { await fsp.rm(work, { force: true }); }
  }

  if (recordingsCsv) {
    for (const line of fs.readFileSync(recordingsCsv, 'utf8').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [ym, url, ...rest] = line.split(',');
      const m = /^(\d{4})-(\d{1,2})$/.exec((ym || '').trim());
      let u; try { u = new URL((url || '').trim()); } catch { /* invalid */ }
      const okHost = u && u.protocol === 'https:' && config.recordingHosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
      if (!m || !okHost) { report.failed.push(`Inspelning: ogiltig rad "${line.slice(0, 80)}"`); continue; }
      if (db.prepare('SELECT 1 FROM recordings WHERE url = ?').get(u.toString())) { report.skipped.push(`Inspelning ${ym} (finns redan)`); continue; }
      const label = `${MONTHS[+m[2] - 1]} ${m[1]}`;
      if (!dryRun) {
        const ed = getOrCreateEdition(+m[1], +m[2]);
        const title = rest.join(',').trim() || `Inspelning – All Hands ${label}`;
        db.prepare('INSERT INTO recordings (id, edition_id, title, url, added_by) VALUES (?,?,?,?,?)')
          .run(crypto.randomBytes(12).toString('base64url'), ed.id, title, u.toString(), by);
      }
      report.added.push(`${label}  ←  inspelning`);
    }
  }

  if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true });
  console.log(`\n${dryRun ? 'TORRKÖRNING – inget sparades\n' : ''}Tillagda (${report.added.length}):`);
  report.added.forEach((x) => console.log(`  ✓ ${x}`));
  if (report.skipped.length) { console.log(`\nHoppade över (${report.skipped.length}):`); report.skipped.forEach((x) => console.log(`  – ${x}`)); }
  if (report.failed.length) { console.log(`\nKunde inte importeras (${report.failed.length}):`); report.failed.forEach((x) => console.log(`  ✗ ${x}`)); }
}

main().catch((e) => { console.error(e); process.exit(1); });
