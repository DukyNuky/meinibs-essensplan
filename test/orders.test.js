'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setNow, item, saveDay } = require('./helpers');
const db = require('../src/db');
const { cancelDay } = require('../src/orders');
const { checkAbsences } = require('../src/absences');
const { MeinibsClient } = require('../src/meinibsClient');

const DAY = '2027-01-13';
const OPEN = { orderPlaced: true, disableOrdering: false, disableRemoval: false, changeOnly: false };

let calls, items, synced, client;
const run = () => cancelDay(DAY, { getClient: async () => client, sync: async () => { synced++; } });

test.beforeEach(() => {
  setNow(`${DAY}T07:00:00`);
  db.db.exec('DELETE FROM absences; DELETE FROM meal_days; DELETE FROM absence_alerts');
  db.addManualAbsences([DAY]);
  calls = [];
  synced = 0;
  items = [
    item(DAY, 'MENU_1', 'Milchreis', { ...OPEN, orderPlaced: false }),
    item(DAY, 'MENU_2', 'Reispfanne, Salat', OPEN),
    item('2027-01-14', 'MENU_1', 'Backfisch', OPEN),
  ];
  client = {
    getOrderPlaceholders: async (y, w) => { calls.push(`${y}-${w}`); return { orderPlaceholder: items }; },
    cancelOrder: async (date, line) => { calls.push(`cancel ${date} ${line}`); items[1] = { ...items[1], orderPlaced: false }; },
  };
});

test('bestellt genau das bestellte Menü des Fehltags ab und kontrolliert es', async () => {
  const r = await run();
  assert.deepEqual([r.ok, r.cancelled], [true, true]);
  assert.match(r.message, /✅ Abbestellt: Mi 13\.01\. Reispfanne/);
  assert.deepEqual(calls, ['2027-2', 'cancel 20270113 MENU_2', '2027-2']);
  assert.equal(synced, 1);
  assert.match((await run()).message, /nichts \(mehr\) bestellt/);
  assert.equal(calls.filter((c) => c.startsWith('cancel')).length, 1);
});

test('kein Erfolg gemeldet, wenn das Essen danach noch bestellt ist', async () => {
  client.cancelOrder = async () => {};
  assert.match((await run()).message, /noch bestellt/);
  client.cancelOrder = async () => { throw new Error('HTTP 422'); };
  assert.equal((await run()).ok, false);
});

test('Fehlermeldung, aber storniert: gilt als abbestellt', async () => {
  client.cancelOrder = async () => { items[1].orderPlaced = false; throw new Error('Zeitüberschreitung'); };
  assert.equal((await run()).cancelled, true);
});

test('Kontrolle nicht möglich: Ergebnis bleibt unklar', async () => {
  const cancel = client.cancelOrder;
  client.cancelOrder = async (...a) => { await cancel(...a); client.getOrderPlaceholders = async () => { throw new Error('weg'); }; };
  const r = await run();
  assert.equal(r.ok, false);
  assert.match(r.message, /Unklar/);
});

test('nichts wird storniert ohne Fehltag, nach 8 Uhr, bei Sperre oder Ausfall', async () => {
  for (const lock of [{ disableOrdering: true }, { changeOnly: true }, { disableRemoval: true }]) {
    items[1] = item(DAY, 'MENU_2', 'Reispfanne', { ...OPEN, ...lock });
    assert.equal((await run()).ok, false);
  }
  items[1] = item(DAY, 'MENU_2', 'Reispfanne', OPEN);
  setNow(`${DAY}T08:00:00`);
  assert.match((await run()).message, /Zu spät/);
  setNow(`${DAY}T07:00:00`);
  db.removeManualAbsence(DAY);
  assert.match((await run()).message, /kein anstehender Fehltag/);
  db.addManualAbsences([DAY]);
  client.getOrderPlaceholders = async () => ({});
  assert.match((await run()).message, /nicht erreichbar/);
  assert.ok(!calls.some((c) => c.startsWith('cancel')));
});

test('zwei gleichzeitige Klicks stornieren nur einmal', async () => {
  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(a.cancelled && b.cancelled, true);
  assert.equal(calls.filter((c) => c.startsWith('cancel')).length, 1);
});

test('Client ruft den Stornoweg mit Anmeldung auf und verträgt leere Antworten', async () => {
  const seen = [];
  const c = new MeinibsClient({ baseUrl: 'http://x/', fetchImpl: async (url, o) => { seen.push([url, o.headers.Authorization]); return { ok: true, json: async () => { throw new Error('leer'); } }; } });
  c.token = 't';
  await c.cancelOrder('20270113', 'MENU_2');
  assert.deepEqual(seen, [['http://x/cancel_order/20270113/MENU_2', 'Bearer t']]);
});

test('Krank-Nachricht hat nur für noch abbestellbare Tage einen Knopf', async () => {
  db.addManualAbsences(['2027-01-14']);
  saveDay(db, DAY, 'Reis', [], { disableOrdering: false });
  saveDay(db, '2027-01-14', 'Backfisch');
  const r = await checkAbsences(async () => true);
  assert.deepEqual(r.keyboard, [
    [['🚫 Mi 13.01. abbestellen', `/essen_abbestellen ${DAY}`]],
    [['meinibs öffnen', 'https://meinibs.de/']],
  ]);
});
