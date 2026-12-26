'use strict';

const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { normalizeDishName } = require('./normalize');
const { deriveDay } = require('./extract');

const DB_PATH = process.env.DB_PATH || './data/meinibis.db';

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS meal_days (
    date TEXT PRIMARY KEY,
    dish_names TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    synced_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS dish_occurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    dish_name TEXT NOT NULL,
    dish_name_normalized TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_dish_occurrences_norm ON dish_occurrences(dish_name_normalized);
  CREATE INDEX IF NOT EXISTS idx_dish_occurrences_date ON dish_occurrences(date);

  CREATE TABLE IF NOT EXISTS ratings (
    date TEXT PRIMARY KEY,
    rating TEXT NOT NULL CHECK(rating IN ('good','neutral','bad')),
    comment TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS budget_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fetched_at TEXT NOT NULL,
    balance REAL,
    raw_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    ok INTEGER,
    message TEXT
  );
`);

// Migration: Spalten kamen nach dem ersten Release dazu - bestehende
// meal_days-Tabellen bekommen sie nachträglich.
const mealDaysColumns = db.prepare(`PRAGMA table_info(meal_days)`).all().map((c) => c.name);
if (!mealDaysColumns.includes('alternatives_json')) {
  db.exec(`ALTER TABLE meal_days ADD COLUMN alternatives_json TEXT NOT NULL DEFAULT '[]'`);
}
if (!mealDaysColumns.includes('can_change_order')) {
  db.exec(`ALTER TABLE meal_days ADD COLUMN can_change_order INTEGER NOT NULL DEFAULT 0`);
}

if (!mealDaysColumns.includes('holiday')) {
  db.exec(`ALTER TABLE meal_days ADD COLUMN holiday TEXT`);
}
if (!mealDaysColumns.includes('price')) {
  db.exec(`ALTER TABLE meal_days ADD COLUMN price REAL`);
}

// Tage, an denen Matheo fehlt (aus WebUntis oder von Hand), an denen er das
// bestellte Essen nicht gegessen hat, und schon verschickte Abbestell-Hinweise.
db.exec(`
  CREATE TABLE IF NOT EXISTS absences (
    date TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('untis','manual')),
    PRIMARY KEY (date, source)
  );
  CREATE TABLE IF NOT EXISTS absence_alerts (
    date TEXT PRIMARY KEY,
    notified_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS skipped_days (
    date TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
  );
`);

// Migration: 'neutral' kam nachträglich zum rating-CHECK dazu - SQLite kann
// CHECK-Constraints nicht per ALTER ändern, also Tabelle bei Bedarf neu bauen.
const ratingsTableSql = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='ratings'`).get();
if (ratingsTableSql && !ratingsTableSql.sql.includes("'neutral'")) {
  db.exec(`
    CREATE TABLE ratings_new (
      date TEXT PRIMARY KEY,
      rating TEXT NOT NULL CHECK(rating IN ('good','neutral','bad')),
      comment TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO ratings_new SELECT date, rating, comment, created_at, updated_at FROM ratings;
    DROP TABLE ratings;
    ALTER TABLE ratings_new RENAME TO ratings;
  `);
}

// Migration: Schnellgründe ("zu wenig", "kalt" ...) zur Bewertung.
if (!db.prepare(`PRAGMA table_info(ratings)`).all().some((c) => c.name === 'tags_json')) {
  db.exec(`ALTER TABLE ratings ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`);
}

const upsertMealDay = db.prepare(`
  INSERT INTO meal_days (date, dish_names, alternatives_json, can_change_order, holiday, price, raw_json, synced_at)
  VALUES (@date, @dish_names, @alternatives_json, @can_change_order, @holiday, @price, @raw_json, @synced_at)
  ON CONFLICT(date) DO UPDATE SET
    dish_names = excluded.dish_names,
    alternatives_json = excluded.alternatives_json,
    can_change_order = excluded.can_change_order,
    holiday = excluded.holiday,
    price = excluded.price,
    raw_json = excluded.raw_json,
    synced_at = excluded.synced_at
`);

const deleteDishOccurrencesForDate = db.prepare(`DELETE FROM dish_occurrences WHERE date = ?`);
const insertDishOccurrence = db.prepare(`
  INSERT INTO dish_occurrences (date, dish_name, dish_name_normalized) VALUES (?, ?, ?)
`);

function writeMealDay({ date, dishNames, alternatives, canChangeOrder, holiday, price, rawJson, syncedAt }) {
  upsertMealDay.run({
    date,
    dish_names: JSON.stringify(dishNames),
    alternatives_json: JSON.stringify(alternatives || []),
    can_change_order: canChangeOrder ? 1 : 0,
    holiday: holiday || null,
    price: price ?? null,
    raw_json: JSON.stringify(rawJson),
    synced_at: syncedAt,
  });
  deleteDishOccurrencesForDate.run(date);
  for (const name of dishNames) insertDishOccurrence.run(date, name, normalizeDishName(name));
}

/**
 * Ersetzt die Tage der angegebenen Zeiträume durch frische Sync-Ergebnisse.
 * Jeder erfolgreich abgefragte Zeitraum ist die alleinige Quelle der Wahrheit,
 * verwaiste Tage darin verschwinden. Alles in einer Transaktion: geht etwas
 * schief, bleibt der alte Stand vollständig stehen.
 */
const replaceMealDays = db.transaction((ranges, days) => {
  for (const { from, to } of ranges) {
    db.prepare(`DELETE FROM dish_occurrences WHERE date BETWEEN ? AND ?`).run(from, to);
    db.prepare(`DELETE FROM meal_days WHERE date BETWEEN ? AND ?`).run(from, to);
  }
  for (const day of days) writeMealDay(day);
});

// Hochzählen, sobald deriveDay() etwas Neues oder anderes liefert: dann werden
// alle gespeicherten Tage beim Start einmal neu aus ihren Rohdaten abgeleitet.
const DERIVE_VERSION = '1';
const rederiveMealDays = db.transaction(() => {
  for (const row of db.prepare(`SELECT date, raw_json, synced_at FROM meal_days`).all()) {
    const items = JSON.parse(row.raw_json);
    if (!Array.isArray(items)) continue;
    writeMealDay({ date: row.date, ...deriveDay(items), rawJson: items, syncedAt: row.synced_at });
  }
  setSetting('derive_version', DERIVE_VERSION);
});

function countMealDays(from, to) {
  return db.prepare(`SELECT COUNT(*) AS c FROM meal_days WHERE date BETWEEN ? AND ?`).get(from, to).c;
}

function listMealDays({ from, to }) {
  return db
    .prepare(
      `SELECT date, dish_names, alternatives_json, can_change_order, holiday, price, synced_at FROM meal_days WHERE date BETWEEN ? AND ? ORDER BY date DESC`
    )
    .all(from, to);
}

function getPriorOccurrences(normalizedName, beforeDate, limit = 5) {
  return db
    .prepare(
      `SELECT DISTINCT date FROM dish_occurrences
       WHERE dish_name_normalized = ? AND date < ?
       ORDER BY date DESC LIMIT ?`
    )
    .all(normalizedName, beforeDate, limit);
}

function getRating(date) {
  return db.prepare(`SELECT * FROM ratings WHERE date = ?`).get(date);
}

function getRatingsForDates(dates) {
  if (!dates.length) return new Map();
  const placeholders = dates.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM ratings WHERE date IN (${placeholders})`).all(...dates);
  return new Map(rows.map((r) => [r.date, r]));
}

const upsertRating = db.transaction((date, rating, comment, tags) => {
  const now = new Date().toISOString();
  // Ohne Kommentar/Gründe (z.B. Antwort aus der Benachrichtigung) bleibt
  // Vorhandenes stehen, statt es zu löschen.
  const old = getRating(date);
  const newComment = comment === undefined ? old?.comment ?? null : comment || null;
  const newTags = tags === undefined ? old?.tags_json ?? '[]' : JSON.stringify(tags);
  db.prepare(
    `INSERT INTO ratings (date, rating, comment, tags_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET rating = excluded.rating, comment = excluded.comment,
       tags_json = excluded.tags_json, updated_at = excluded.updated_at`
  ).run(date, rating, newComment, newTags, now, now);
  db.prepare(`DELETE FROM skipped_days WHERE date = ?`).run(date);
});

/** "Nicht gegessen": zählt weder als offen noch als bewertet. */
const skipDay = db.transaction((date) => {
  db.prepare(`DELETE FROM ratings WHERE date = ?`).run(date);
  db.prepare(`INSERT OR IGNORE INTO skipped_days (date, created_at) VALUES (?, ?)`).run(date, new Date().toISOString());
});

function unskipDay(date) {
  db.prepare(`DELETE FROM skipped_days WHERE date = ?`).run(date);
}

function getSkippedDates() {
  return new Set(db.prepare(`SELECT date FROM skipped_days`).all().map((r) => r.date));
}

/** Ersetzt alle Fehltage einer Quelle im Zeitraum. */
const replaceAbsences = db.transaction((source, from, to, dates) => {
  db.prepare(`DELETE FROM absences WHERE source = ? AND date BETWEEN ? AND ?`).run(source, from, to);
  const insert = db.prepare(`INSERT OR IGNORE INTO absences (date, source) VALUES (?, ?)`);
  for (const date of dates) insert.run(date, source);
});

function addManualAbsences(dates) {
  const insert = db.prepare(`INSERT OR IGNORE INTO absences (date, source) VALUES (?, 'manual')`);
  db.transaction(() => dates.forEach((d) => insert.run(d)))();
}

function removeManualAbsence(date) {
  db.prepare(`DELETE FROM absences WHERE date = ? AND source = 'manual'`).run(date);
}

/** Map Datum -> Quellen, z.B. { '2027-01-13' => ['untis'] } */
function getAbsences(from = '0000-01-01') {
  const map = new Map();
  for (const r of db.prepare(`SELECT date, source FROM absences WHERE date >= ? ORDER BY date, source`).all(from)) {
    map.set(r.date, [...(map.get(r.date) || []), r.source]);
  }
  return map;
}

function getAlertedDates() {
  return new Set(db.prepare(`SELECT date FROM absence_alerts`).all().map((r) => r.date));
}

function markAlerted(dates) {
  const insert = db.prepare(`INSERT OR IGNORE INTO absence_alerts (date, notified_at) VALUES (?, ?)`);
  db.transaction(() => dates.forEach((d) => insert.run(d, new Date().toISOString())))();
}

function deleteRating(date) {
  db.prepare(`DELETE FROM ratings WHERE date = ?`).run(date);
}

function logSyncStart() {
  const startedAt = new Date().toISOString();
  const info = db.prepare(`INSERT INTO sync_log (started_at) VALUES (?)`).run(startedAt);
  return info.lastInsertRowid;
}

function logSyncFinish(id, ok, message) {
  db.prepare(`UPDATE sync_log SET finished_at = ?, ok = ?, message = ? WHERE id = ?`).run(
    new Date().toISOString(),
    ok ? 1 : 0,
    message || null,
    id
  );
}

function getLastSync() {
  return db.prepare(`SELECT * FROM sync_log ORDER BY id DESC LIMIT 1`).get();
}

function insertBudgetSnapshot({ fetchedAt, balance, rawJson }) {
  db.prepare(`INSERT INTO budget_snapshots (fetched_at, balance, raw_json) VALUES (?, ?, ?)`).run(
    fetchedAt,
    balance,
    JSON.stringify(rawJson)
  );
}

function getLastSuccessfulSync() {
  return db.prepare(`SELECT * FROM sync_log WHERE ok = 1 ORDER BY id DESC LIMIT 1`).get();
}

function getLatestBudget() {
  return db.prepare(`SELECT fetched_at, balance FROM budget_snapshots ORDER BY id DESC LIMIT 1`).get();
}

function getSetting(key) {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

function getRawMealJson(date) {
  const row = db.prepare(`SELECT raw_json FROM meal_days WHERE date = ?`).get(date);
  return row ? JSON.parse(row.raw_json) : null;
}

function getLatestBudgetRaw() {
  const row = db
    .prepare(`SELECT fetched_at, balance, raw_json FROM budget_snapshots ORDER BY id DESC LIMIT 1`)
    .get();
  if (!row) return null;
  return { fetched_at: row.fetched_at, balance: row.balance, raw_json: JSON.parse(row.raw_json) };
}

if (getSetting('derive_version') !== DERIVE_VERSION) rederiveMealDays();

module.exports = {
  db,
  replaceMealDays,
  countMealDays,
  skipDay,
  unskipDay,
  getSkippedDates,
  replaceAbsences,
  addManualAbsences,
  removeManualAbsence,
  getAbsences,
  getAlertedDates,
  markAlerted,
  getLastSuccessfulSync,
  listMealDays,
  getPriorOccurrences,
  getRating,
  getRatingsForDates,
  upsertRating,
  deleteRating,
  logSyncStart,
  logSyncFinish,
  getLastSync,
  insertBudgetSnapshot,
  getLatestBudget,
  getSetting,
  setSetting,
  getRawMealJson,
  getLatestBudgetRaw,
};
