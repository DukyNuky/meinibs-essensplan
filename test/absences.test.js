'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setNow, saveDay } = require('./helpers');
const db = require('../src/db');
const { lunchDates, storeUntisAbsences, checkAbsences, orderedAbsentDays } = require('../src/absences');

const OPEN = { disableOrdering: false, disableReason: null };
const WINDOW = { from: '2027-01-01', to: '2027-02-28' };
const sick = (start_date, end_date = start_date, start_time = '08:00', end_time = '15:30') => ({ start_date, end_date, start_time, end_time });

let refreshes;
const refresh = async (age) => { refreshes.push(age); return true; };

test.beforeEach(() => {
  refreshes = [];
  setNow('2027-01-13T07:00:00'); // Mittwoch
  db.db.exec('DELETE FROM meal_days; DELETE FROM dish_occurrences; DELETE FROM absences; DELETE FROM absence_alerts');
});

test('krank + bestellt ergibt genau einen Hinweis, bis er quittiert ist', async () => {
  saveDay(db, '2027-01-13', 'Rinderbolognese mit Nudeln', [], OPEN);
  saveDay(db, '2027-01-14', 'Backfisch mit Kartoffelsalat', [], OPEN);
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13', '2027-01-14')] });
  const r = await checkAbsences(refresh);
  assert.equal(r.alert, true);
  assert.match(r.message, /Mi 13\.01\. Rinderbolognese\n• Do 14\.01\. Backfisch\n/);
  assert.match(r.message, /bis 8 Uhr am Essenstag abbestellen/);
  assert.deepEqual(refreshes, [5]);
  assert.equal((await checkAbsences(refresh)).alert, true);
  db.markAlerted(r.days.map((d) => d.date));
  assert.equal((await checkAbsences(refresh)).alert, false);
});

test('ohne Bestellung kein Hinweis und nur seltenes Auffrischen', async () => {
  saveDay(db, '2027-01-13', null, ['Reis'], OPEN);
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13')] });
  assert.equal((await checkAbsences(refresh)).alert, false);
  assert.deepEqual(refreshes, [180]);
});

test('zwischenzeitlich abbestellt: das Auffrischen verhindert den Hinweis', async () => {
  saveDay(db, '2027-01-13', 'Reis', [], OPEN);
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13')] });
  const r = await checkAbsences(async () => { saveDay(db, '2027-01-13', null, ['Reis'], OPEN); return true; });
  assert.equal(r.alert, false);
});

test('Bestellschluss und veraltete Daten stehen im Text', async () => {
  saveDay(db, '2027-01-13', 'Reispfanne');
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13')] });
  const r = await checkAbsences(async () => false);
  assert.match(r.message, /Bestellschluss laut meinibs vorbei/);
  assert.match(r.message, /letzte bekannte Stand/);
  assert.doesNotMatch(r.message, /am Essenstag abbestellen/);
});

test('ab 8 Uhr kein Hinweis mehr für heute, wohl aber für morgen', async () => {
  saveDay(db, '2027-01-13', 'Reis', [], OPEN);
  saveDay(db, '2027-01-14', 'Backfisch', [], OPEN);
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13', '2027-01-14')] });
  setNow('2027-01-13T07:59:00');
  assert.deepEqual((await checkAbsences(refresh)).days.map((d) => d.date), ['2027-01-13', '2027-01-14']);
  setNow('2027-01-13T08:00:00');
  assert.deepEqual((await checkAbsences(refresh)).days.map((d) => d.date), ['2027-01-14']);
  // Auf der Elternseite bleibt heute sichtbar, aber als nicht mehr abbestellbar.
  assert.deepEqual(orderedAbsentDays().map((d) => d.cancelable), [false, true]);
});

test('nur Fehlzeiten über Mittag zählen, Wochenenden nie', () => {
  assert.deepEqual(lunchDates(sick('2027-01-13', '2027-01-13', '08:15', '08:30')), []);
  assert.deepEqual(lunchDates(sick('2027-01-13', '2027-01-13', '10:05', '15:30')), ['2027-01-13']);
  assert.deepEqual(lunchDates(sick('2027-01-15', '2027-01-18')), ['2027-01-15', '2027-01-18']);
  assert.deepEqual(lunchDates({ start_date: '2027-01-13', end_date: '2027-01-13' }), ['2027-01-13']);
  assert.deepEqual(lunchDates({ start_date: 'quatsch', end_date: '2027-01-13' }), []);
});

test('zurückgezogene Krankmeldung verschwindet, die von Hand bleibt', () => {
  storeUntisAbsences({ ...WINDOW, absences: [sick('2027-01-13')] });
  db.addManualAbsences(['2027-01-14']);
  storeUntisAbsences({ ...WINDOW, absences: [] });
  assert.deepEqual([...db.getAbsences().keys()], ['2027-01-14']);
});
