'use strict';

const { mock } = require('node:test');

// Jede Testdatei läuft in einem eigenen Prozess mit eigener Datenbank im Speicher.
process.env.DB_PATH = ':memory:';

/** Stellt die Uhr auf eine Zeit in Europe/Berlin (Winterzeit). */
function setNow(iso) {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: new Date(`${iso}+01:00`) });
}

function item(date, menuLine, menuName, opts = {}) {
  return {
    serviceDay: `${date}T01:00:00+01:00`, menuLine, menuName,
    orderPlaced: false, disableOrdering: true, disableReason: 'Bestellung geschlossen',
    quantity: opts.orderPlaced ? 1 : 0, menuPrice: opts.orderPlaced ? 4.76 : null, ...opts,
  };
}

/** Speichert einen Tag so, wie ihn der Sync speichern würde. */
function saveDay(db, date, ordered, alternatives = [], opts = {}) {
  const { deriveDay } = require('../src/extract');
  const items = [
    ...(ordered ? [item(date, 'MENU_1', ordered, { orderPlaced: true, ...opts })] : []),
    ...alternatives.map((a, i) => item(date, `MENU_${i + 2}`, a, opts)),
  ];
  db.replaceMealDays([{ from: date, to: date }], [
    { date, ...deriveDay(items), rawJson: items, syncedAt: new Date().toISOString() },
  ]);
}

module.exports = { setNow, item, saveDay };
