'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setNow, saveDay } = require('./helpers');
const db = require('../src/db');
const insights = require('../src/insights');
const { splitDish, shortDish, groupsOf } = require('../src/ingredients');

const OPEN = { disableOrdering: false, disableReason: null };

test.beforeEach(() => {
  setNow('2026-12-15T16:00:00'); // Dienstag
  db.db.exec('DELETE FROM meal_days; DELETE FROM dish_occurrences; DELETE FROM ratings; DELETE FROM absences; DELETE FROM skipped_days; DELETE FROM budget_snapshots');
});

test('offen sind nur bestellte, servierte Essen ohne Fehltag und "nicht gegessen"', () => {
  saveDay(db, '2026-12-07', 'Rindergulasch');
  saveDay(db, '2026-12-08', 'Backfisch');
  saveDay(db, '2026-12-09', null, ['Farfalle', 'Gulasch']);
  saveDay(db, '2026-12-10', 'Schnitzel');
  saveDay(db, '2026-12-14', 'Chili sin Carne');
  saveDay(db, '2026-12-15', 'Fusilli-Nudeln');
  saveDay(db, '2026-12-16', 'Pfannkuchen');
  db.upsertRating('2026-12-07', 'good');
  db.replaceAbsences('untis', '2026-12-01', '2026-12-31', ['2026-12-08']);
  db.skipDay('2026-12-10');
  assert.deepEqual(insights.openRatings().map((o) => o.date), ['2026-12-15', '2026-12-14']);
  const s = insights.stats();
  assert.deepEqual([s.totalDays, s.good, s.unrated], [3, 1, 2]);
});

test('vor dem Mittag wird noch nicht nach heute gefragt', () => {
  setNow('2026-12-15T09:00:00');
  saveDay(db, '2026-12-15', 'Fusilli');
  assert.equal(insights.openRatings().length, 0);
});

test('Serie: heute offen bricht sie nicht, eine Lücke schon, Nachholen heilt sie', () => {
  for (const d of ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-14', '2026-12-15']) saveDay(db, d, 'Reis');
  for (const d of ['2026-12-08', '2026-12-10', '2026-12-14']) db.upsertRating(d, 'good');
  assert.equal(insights.rewards().streak, 2);
  db.upsertRating('2026-12-09', 'bad');
  assert.equal(insights.rewards().streak, 4);
  db.upsertRating('2026-12-15', 'neutral');
  const r = insights.rewards();
  assert.equal(r.streak, 5);
  assert.ok(r.stickers.some((s) => s.label === '5 in Folge'));
});

test('Lieblings- und Reinfall-Liste überschneiden sich nie', () => {
  saveDay(db, '2026-12-08', 'Fusilli');
  saveDay(db, '2026-12-09', 'Linsensuppe');
  saveDay(db, '2026-12-10', 'Reispfanne');
  db.upsertRating('2026-12-08', 'good');
  db.upsertRating('2026-12-09', 'bad');
  db.upsertRating('2026-12-10', 'neutral');
  const s = insights.stats();
  assert.deepEqual(s.mostLoved.map((d) => d.name), ['Fusilli']);
  assert.deepEqual(s.mostDisliked.map((d) => d.name), ['Linsensuppe']);
});

test('Empfehlung überträgt Vorlieben auf unbekannte Gerichte und schweigt ohne klaren Favoriten', () => {
  saveDay(db, '2026-12-07', 'Fusilli an Pesto');
  saveDay(db, '2026-12-08', 'Penne mit Pilzen');
  saveDay(db, '2026-12-09', 'Linsensuppe');
  saveDay(db, '2026-12-10', 'Linseneintopf');
  for (const d of ['2026-12-07', '2026-12-08']) db.upsertRating(d, 'good');
  for (const d of ['2026-12-09', '2026-12-10']) db.upsertRating(d, 'bad');
  const taste = insights.buildTaste();
  const r = insights.recommend(['Linsen-Curry', 'Farfalle mit Rucola'], taste);
  assert.equal(r.dish, 'Farfalle mit Rucola');
  assert.match(r.reason, /Nudeln: 2× 👍/);
  assert.equal(insights.recommend(['Farfalle', 'Spaghetti'], taste), null);
  assert.equal(insights.recommend(['Farfalle', 'Überraschung'], taste), null);
});

test('Bestell-Erinnerung: abends nur morgen, sonntags die ganze Woche', () => {
  saveDay(db, '2026-12-16', null, ['Reispfanne', 'Fusilli'], OPEN);
  saveDay(db, '2026-12-17', null, ['Suppe', 'Penne'], OPEN);
  const dienstag = insights.orderReminder('2026-12-15');
  assert.match(dienstag, /Mi 16\.12\./);
  assert.doesNotMatch(dienstag, /17\.12\./);
  assert.match(insights.orderReminder('2026-12-13'), /17\.12\./);
  assert.equal(insights.orderReminder('2026-12-11'), null);
});

test('keine Bestell-Erinnerung bei Ferien, Bestellschluss, Bestellung oder Fehltag', () => {
  saveDay(db, '2026-12-16', null, ['Reispfanne']);
  assert.equal(insights.orderReminder(), null);
  saveDay(db, '2026-12-16', 'Reispfanne', ['Fusilli'], OPEN);
  assert.equal(insights.orderReminder(), null);
  saveDay(db, '2026-12-16', null, ['Reispfanne'], OPEN);
  db.addManualAbsences(['2026-12-16']);
  assert.equal(insights.orderReminder(), null);
});

test('abends nochmals warnen, wenn das Essen trotz Fehltag bestellt ist', () => {
  saveDay(db, '2026-12-16', 'Reispfanne', [], OPEN);
  db.addManualAbsences(['2026-12-16']);
  assert.match(insights.orderReminder(), /noch bestellt/);
});

test('Guthaben reicht für ganze Essen, Warnung unter der Grenze', () => {
  saveDay(db, '2026-12-15', 'Reis');
  db.insertBudgetSnapshot({ fetchedAt: 'x', balance: 58.5, rawJson: {} });
  let b = insights.budgetOutlook();
  assert.deepEqual([b.mealPrice, b.mealsLeft, b.low], [4.76, 12, false]);
  assert.deepEqual(b.months, [{ month: '2026-12', cost: 4.76, meals: 1 }]);
  db.insertBudgetSnapshot({ fetchedAt: 'y', balance: -3.5, rawJson: {} });
  b = insights.budgetOutlook();
  assert.deepEqual([b.mealsLeft, b.low], [0, true]);
});

test('Antwort aus der Benachrichtigung löscht vorhandenen Kommentar nicht', () => {
  db.upsertRating('2026-12-15', 'good', 'lecker', ['zu wenig']);
  db.upsertRating('2026-12-15', 'bad');
  const r = db.getRating('2026-12-15');
  assert.deepEqual([r.rating, r.comment, r.tags_json], ['bad', 'lecker', '["zu wenig"]']);
});

test('Gerichtnamen zerlegen', () => {
  const name = 'Rinderbolognese «R» mit Spiralnudeln und geriebenen Hartkäse, Salat vom Buffet - Joghurt Pfirsich-Maracuja';
  assert.deepEqual(splitDish(name), {
    main: 'Rinderbolognese «R» mit Spiralnudeln und geriebenen Hartkäse',
    side: 'Salat · Joghurt Pfirsich-Maracuja',
  });
  assert.equal(shortDish(name), 'Rinderbolognese');
  assert.equal(shortDish('Drei Pfannkuchen mit Apfelmus, Salat vom Buffet - Frischobst'), 'Drei Pfannkuchen');
  assert.ok(!groupsOf('Süßkartoffeleintopf').some((g) => g.key === 'kartoffeln'));
  assert.ok(groupsOf(name).some((g) => g.key === 'nudeln'));
});
