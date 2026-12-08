'use strict';
// Uses Node's built-in SQLite (node:sqlite) – no native build step needed.
const fs = require('node:fs');
const config = require('./config');

process.removeAllListeners('warning'); // hide the "SQLite is experimental" notice
const { DatabaseSync } = require('node:sqlite');

fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(config.uploadDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(require('node:path').join(config.dataDir, 'incoming'), { recursive: true, mode: 0o700 });

const db = new DatabaseSync(config.dbFile);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS editions (
    id          INTEGER PRIMARY KEY,
    year        INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
    month       INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    note        TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (year, month)
  );

  CREATE TABLE IF NOT EXISTS decks (
    id            TEXT PRIMARY KEY,               -- random, not guessable
    edition_id    INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    title         TEXT NOT NULL,
    original_name TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('pdf','pptx')),
    size          INTEGER NOT NULL,
    sha256        TEXT NOT NULL UNIQUE,
    slide_count   INTEGER,
    has_preview   INTEGER NOT NULL DEFAULT 0,
    has_thumb     INTEGER NOT NULL DEFAULT 0,
    search_text   TEXT NOT NULL DEFAULT '',
    uploaded_by   TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS recordings (
    id          TEXT PRIMARY KEY,
    edition_id  INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    url         TEXT NOT NULL,
    added_by    TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS users (
    email       TEXT PRIMARY KEY,
    name        TEXT NOT NULL DEFAULT '',
    role        TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('viewer','editor','admin')),
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    last_login  TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id_hash     TEXT PRIMARY KEY,                 -- sha256 of the cookie value
    email       TEXT,                             -- NULL for guests
    csrf        TEXT NOT NULL,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id      INTEGER PRIMARY KEY,
    at      TEXT NOT NULL DEFAULT (datetime('now')),
    actor   TEXT NOT NULL,
    action  TEXT NOT NULL,
    target  TEXT NOT NULL DEFAULT '',
    ip      TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS decks_edition ON decks(edition_id);
  CREATE INDEX IF NOT EXISTS recordings_edition ON recordings(edition_id);
  CREATE INDEX IF NOT EXISTS sessions_exp ON sessions(expires_at);
`);

function audit(actor, action, target = '', ip = '') {
  db.prepare('INSERT INTO audit_log (actor, action, target, ip) VALUES (?,?,?,?)').run(actor, action, String(target), ip || '');
}

function getOrCreateEdition(year, month) {
  db.prepare('INSERT OR IGNORE INTO editions (year, month) VALUES (?, ?)').run(year, month);
  return db.prepare('SELECT * FROM editions WHERE year = ? AND month = ?').get(year, month);
}

module.exports = { db, audit, getOrCreateEdition };
