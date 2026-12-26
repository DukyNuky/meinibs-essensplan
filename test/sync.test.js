'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setNow, item, saveDay } = require('./helpers');
const db = require('../src/db');
const { runSync, ensureFresh } = require('../src/sync');
const { isoWeekRange } = require('../src/dateUtils');

const client = (byWeek) => async () => ({
  getOrderPlaceholders: async (y, w) => byWeek(y, w),
  getPrepaidStatus: async () => ({ currentVSaldo: 58.5 }),
});
const names = () => db.listMealDays({ from: '0000', to: '9999' }).map((d) => [d.date, JSON.parse(d.dish_names)[0]]);

test.beforeEach(() => {
  setNow('2026-12-15T18:00:00');
  db.db.exec('DELETE FROM meal_days; DELETE FROM dish_occurrences; DELETE FROM sync_log');
  saveDay(db, '2026-12-08', 'Backfisch');
  saveDay(db, '2026-12-15', 'Altes Gericht');
});

test('Ausfall aller Wochen löscht nichts und meldet einen Fehler', async () => {
  await assert.rejects(runSync(client(() => { throw new Error('HTTP 503'); })), /keine einzige Woche/);
  assert.equal(names().length, 2);
  assert.equal(db.getLastSync().ok, 0);
});

test('nur leere Wochen löschen ebenfalls nichts', async () => {
  await assert.rejects(runSync(client(() => ({ orderPlaceholder: [] }))), /nur leere Wochen/);
  assert.equal(names().length, 2);
});

test('fällt eine Woche aus, bleibt nur diese auf altem Stand', async () => {
  const result = await runSync(client((y, w) => {
    if (w === 50) throw new Error('Timeout');
    return { orderPlaceholder: w === 51 ? [item('2026-12-15', 'MENU_1', 'Neues Gericht', { orderPlaced: true })] : [] };
  }));
  assert.match(result.message, /1 Wochen nicht erreichbar/);
  assert.deepEqual(names(), [['2026-12-15', 'Neues Gericht'], ['2026-12-08', 'Backfisch']]);
});

test('Platzhalter verschwinden, Ferienname und Preis bleiben', async () => {
  await runSync(client((y, w) => ({
    orderPlaceholder: w === 51 ? [
      item('2026-12-15', 'MENU_1', 'Fusilli\n\n', { orderPlaced: true }),
      item('2026-12-16', 'MENU_1', 'Essen für Menülinie Menü 1\n', { disableReason: 'Bestellung geschlossen - Feiertag  (Weihnachtsferien)' }),
      item('2026-12-17', 'MENU_1', 'Menü 1', { disableReason: null }),
    ] : [],
  })));
  const days = db.listMealDays({ from: '2026-12-14', to: '2026-12-20' });
  assert.deepEqual(days.map((d) => [d.date, d.holiday, d.price, d.alternatives_json]), [
    ['2026-12-16', 'Weihnachtsferien', null, '[]'],
    ['2026-12-15', null, 4.76, '[]'],
  ]);
});

test('gleichzeitige Syncs teilen sich einen Lauf', async () => {
  let logins = 0;
  const c = async () => { logins += 1; return client(() => ({ orderPlaceholder: [item('2026-12-15', 'MENU_1', 'X-Gericht')] }))(); };
  await Promise.all([runSync(c), runSync(c)]);
  assert.equal(logins, 1);
});

test('ensureFresh synchronisiert nur bei zu alten Daten und meldet Ausfälle', async () => {
  let runs = 0;
  const ok = () => { runs += 1; return runSync(client(() => ({ orderPlaceholder: [item('2026-12-15', 'MENU_1', 'X-Gericht')] }))); };
  assert.equal(await ensureFresh(60, ok), true);
  assert.equal(await ensureFresh(60, ok), true);
  assert.equal(runs, 1);
  setNow('2026-12-15T19:30:00');
  assert.equal(await ensureFresh(60, async () => { throw new Error('weg'); }), false);
});

test('ISO-Wochen über den Jahreswechsel', () => {
  assert.deepEqual(isoWeekRange(2026, 53), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(isoWeekRange(2027, 1), { from: '2027-01-04', to: '2027-01-10' });
});
