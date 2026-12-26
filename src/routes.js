'use strict';

const express = require('express');
const db = require('./db');
const { normalizeDishName } = require('./normalize');
const insights = require('./insights');
const absences = require('./absences');
const parents = require('./parents');
const { cancelDay } = require('./orders');
const { splitDish, groupsOf } = require('./ingredients');
const { runSync, ensureFresh } = require('./sync');
const scheduler = require('./scheduler');
const { todayInSchoolTimezone, addDaysISO, isISODate } = require('./tz');
const { formatYYYYMMDD } = require('./dateUtils');
const { withClient } = require('./debugClient');

const router = express.Router();

// Express 4 reicht abgelehnte Promises nicht weiter - ohne das würde ein Fehler
// in einer async-Route den ganzen Prozess beenden.
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.get('/health', (req, res) => res.json({ ok: true }));

// --- Elternbereich ---
// Gilt für alles, was nur der Eltern-Tab braucht. Die Wege für Home Assistant
// (/ha, /ha/..., /meals/:date/rating) bleiben offen.
router.use(['/absences', '/sync', '/budget', '/stats', '/settings', '/debug'], parents.requireParent);

router.get('/parent', (req, res) => res.json(parents.status(req)));

router.post('/parent/login', (req, res) => {
  const error = parents.checkPin(req.body?.pin);
  if (error) return res.status(403).json({ ok: false, message: error });
  parents.remember(res);
  res.json({ ok: true });
});

router.post('/parent/logout', (req, res) => {
  parents.forget(res);
  res.json({ ok: true });
});

router.put('/parent/pin', parents.requireParent, (req, res) => {
  if (!parents.isValidPin(req.body?.pin)) {
    return res.status(400).json({ ok: false, message: 'Bitte 4 bis 8 Ziffern eingeben.' });
  }
  parents.setPin(req.body.pin);
  parents.remember(res); // wer sie setzt, soll sie nicht gleich eingeben müssen
  res.json({ ok: true });
});

router.put('/parent/devices', parents.requireParent, (req, res) => {
  if (!parents.isValidDevices(req.body?.devices)) {
    return res.status(400).json({ ok: false, message: 'Ungültige Geräteliste.' });
  }
  parents.setDevices(req.body.devices);
  res.json({ ok: true });
});

function priorDatesWithRatings(dishName, beforeDate, limit) {
  const prior = db.getPriorOccurrences(normalizeDishName(dishName), beforeDate, limit);
  if (!prior.length) return [];
  const priorRatings = db.getRatingsForDates(prior.map((p) => p.date));
  return prior.map((p) => ({
    date: p.date,
    rating: priorRatings.get(p.date)?.rating || null,
    comment: priorRatings.get(p.date)?.comment || null,
  }));
}

router.get('/meals', (req, res) => {
  const to = req.query.to || todayInSchoolTimezone();
  const from = req.query.from || '0000-01-01';
  const days = insights.listDays(from, to);
  const ratings = db.getRatingsForDates(days.map((d) => d.date));
  const absent = db.getAbsences();
  const skipped = db.getSkippedDates();
  const taste = insights.buildTaste();

  const withPrior = (names, date, limit) =>
    names
      .map((dish) => ({ dish, priorDates: priorDatesWithRatings(dish, date, limit) }))
      .filter((r) => r.priorDates.length);

  res.json(
    days.map((day) => {
      const rating = ratings.get(day.date);
      return {
        ...day,
        dishes: day.dishNames.map((name) => ({ ...splitDish(name), emojis: groupsOf(name).map((g) => g.emoji) })),
        served: insights.isServed(day.date),
        absent: absent.has(day.date),
        skipped: skipped.has(day.date),
        rating: rating?.rating || null,
        comment: rating?.comment || null,
        tags: JSON.parse(rating?.tags_json || '[]'),
        repeats: withPrior(day.dishNames, day.date, 3),
        // Auch für die (noch) nicht gewählten Alternativen frühere Vorkommen samt
        // Bewertung mitliefern - hilft bei der Auswahl, welches Menü man bucht.
        alternativeRepeats: withPrior(day.alternatives, day.date, 5),
        recommendation: day.canChangeOrder
          ? insights.recommend([...day.dishNames, ...day.alternatives], taste)
          : null,
      };
    })
  );
});

router.param('date', (req, res, next, date) => {
  if (!isISODate(date)) return res.status(400).json({ ok: false, message: 'Ungültiges Datum.' });
  next();
});

router.put('/meals/:date/rating', (req, res) => {
  const { date } = req.params;
  const { rating, comment, tags } = req.body || {};
  if (!['good', 'neutral', 'bad'].includes(rating)) {
    return res.status(400).json({ ok: false, message: "rating muss 'good', 'neutral' oder 'bad' sein." });
  }
  if (date > todayInSchoolTimezone()) {
    return res.status(400).json({ ok: false, message: 'Das Essen kommt erst noch.' });
  }
  if (comment !== undefined && comment !== null && typeof comment !== 'string') {
    return res.status(400).json({ ok: false, message: 'Ungültiger Kommentar.' });
  }
  if (tags !== undefined && !(Array.isArray(tags) && tags.length <= 10 && tags.every((t) => typeof t === 'string' && t.length <= 40))) {
    return res.status(400).json({ ok: false, message: 'Ungültige Gründe.' });
  }
  db.upsertRating(date, rating, comment, tags);
  res.json({ ok: true, rewards: insights.rewards() });
});

router.delete('/meals/:date/rating', (req, res) => {
  db.deleteRating(req.params.date);
  res.json({ ok: true });
});

// "Nicht gegessen" - der Tag gilt damit als erledigt.
router.put('/meals/:date/skip', (req, res) => {
  db.skipDay(req.params.date);
  res.json({ ok: true, rewards: insights.rewards() });
});

router.delete('/meals/:date/skip', (req, res) => {
  db.unskipDay(req.params.date);
  res.json({ ok: true });
});

router.get('/open', (req, res) => {
  const eaten = insights.eatenDays();
  res.json({
    open: insights.openRatings(eaten).map((o) => ({ ...o, dishes: o.dishNames.map(splitDish) })),
    rewards: insights.rewards(eaten),
  });
});

// --- Fehltage ---
router.get('/absences', (req, res) => {
  const list = [...db.getAbsences(todayInSchoolTimezone())].map(([date, sources]) => ({ date, sources }));
  res.json({ absences: list, ordered: absences.orderedAbsentDays() });
});

router.post('/absences', wrap(async (req, res) => {
  const { from, to } = req.body || {};
  if (!isISODate(from) || !isISODate(to) || to < from || to > addDaysISO(from, 60)) {
    return res.status(400).json({ ok: false, message: 'Bitte einen gültigen Zeitraum angeben (höchstens 60 Tage).' });
  }
  const dates = absences.lunchDates({ start_date: from, end_date: to });
  if (!dates.length) return res.status(400).json({ ok: false, message: 'In dem Zeitraum liegt kein Schultag.' });
  db.addManualAbsences(dates);
  const fresh = await ensureFresh(5);
  res.json({ ok: true, fresh, ordered: absences.orderedAbsentDays().filter((d) => dates.includes(d.date)) });
}));

router.delete('/absences/:date', (req, res) => {
  db.removeManualAbsence(req.params.date);
  res.json({ ok: true });
});

// Schlägt das Abbestellen fehl, ist das ein normales Ergebnis mit Text (Status 200).
router.post('/absences/:date/cancel', wrap(async (req, res) => {
  const result = await cancelDay(req.params.date);
  res.json({ ok: true, done: result.ok, message: result.message });
}));

// --- Home Assistant ---
// Kompakter Stand für Sensoren und Automationen.
router.get('/ha', (req, res) => {
  const today = todayInSchoolTimezone();
  const day = insights.listDays(today, today)[0];
  const eaten = insights.eatenDays();
  const open = insights.openRatings(eaten);
  const todayOpen = open.find((o) => o.date === today);
  const budget = insights.budgetOutlook();
  res.json({
    today: {
      date: today,
      dish: day?.dishNames.length ? splitDish(day.dishNames[0]).main : null,
      holiday: day?.holiday || null,
      absent: db.getAbsences(today).has(today),
      rating: db.getRating(today)?.rating || null,
    },
    ask: todayOpen ? { date: todayOpen.date, dish: todayOpen.short } : null,
    open: open.slice(0, 5).map(({ date, short }) => ({ date, dish: short })),
    open_count: open.length,
    streak: insights.rewards(eaten).streak,
    balance: budget?.balance ?? null,
    meals_left: budget?.mealsLeft ?? null,
    budget_low: budget?.low ?? false,
  });
});

router.get('/ha/order-reminder', wrap(async (req, res) => {
  const fresh = await ensureFresh(60);
  // Mit veralteten Daten lieber schweigen als an Bestelltes erinnern.
  const message = fresh ? insights.orderReminder() : null;
  res.json({ fresh, message, keyboard: message ? absences.pendingCancelKeyboard() : [] });
}));

// Abwesenheiten aus WebUntis. Antwortet mit fertigem Text, wenn etwas
// abzubestellen ist; erst /absences/ack merkt den Hinweis als verschickt.
router.post('/ha/absences', wrap(async (req, res) => {
  const { from, to, absences: list } = req.body || {};
  if (!isISODate(from) || !isISODate(to) || !Array.isArray(list)) {
    return res.status(400).json({ ok: false, message: 'from, to und absences erwartet.' });
  }
  absences.storeUntisAbsences({ from, to, absences: list.filter((a) => a && typeof a === 'object') });
  res.json(await absences.checkAbsences());
}));

// Knopf aus Telegram. Bestellt nur Fehltage ab, siehe orders.js.
router.post('/ha/cancel', wrap(async (req, res) => {
  if (!isISODate(req.body?.date)) return res.status(400).json({ ok: false, message: 'Ungültiges Datum.' });
  res.json(await cancelDay(req.body.date));
}));

router.post('/ha/absences/ack', (req, res) => {
  const dates = req.body?.dates;
  if (!Array.isArray(dates) || !dates.every(isISODate)) {
    return res.status(400).json({ ok: false, message: 'dates erwartet.' });
  }
  db.markAlerted(dates);
  res.json({ ok: true });
});

router.post('/sync', wrap(async (req, res) => {
  try {
    const result = await runSync();
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
}));

router.get('/sync/last', (req, res) => {
  res.json(db.getLastSync() || null);
});

router.get('/budget', (req, res) => {
  res.json(insights.budgetOutlook());
});

router.put('/settings/budget-warning', (req, res) => {
  const meals = Number(req.body?.meals);
  if (!Number.isInteger(meals) || meals < 0 || meals > 50) {
    return res.status(400).json({ ok: false, message: 'Bitte eine Zahl zwischen 0 und 50 angeben.' });
  }
  db.setSetting('budget_warn_meals', String(meals));
  res.json({ ok: true });
});

router.get('/stats', (req, res) => {
  res.json(insights.stats());
});

router.get('/settings/sync-schedule', (req, res) => {
  res.json(scheduler.getScheduleForApi());
});

router.put('/settings/sync-schedule', (req, res) => {
  const weekday = Number(req.body?.weekday);
  const hour = Number(req.body?.hour);
  const minute = Number(req.body?.minute);
  const valid =
    Number.isInteger(weekday) && weekday >= 0 && weekday <= 7 && // 7 = täglich
    Number.isInteger(hour) && hour >= 0 && hour <= 23 &&
    Number.isInteger(minute) && minute >= 0 && minute <= 59;
  if (!valid) {
    return res.status(400).json({ ok: false, message: 'Ungültiger Zeitplan.' });
  }
  scheduler.updateSchedule({ weekday, hour, minute });
  res.json({ ok: true });
});

// Diagnose-Endpunkte, um die rohen API-Antworten von meinibs.de zu prüfen, falls
// Gerichtnamen oder Guthaben falsch/leer extrahiert werden (siehe src/extract.js).
router.get('/debug/meal/:date', (req, res) => {
  const raw = db.getRawMealJson(req.params.date);
  if (!raw) return res.status(404).json({ ok: false, message: 'Kein Eintrag für dieses Datum.' });
  res.json(raw);
});

router.get('/debug/budget', (req, res) => {
  const raw = db.getLatestBudgetRaw();
  if (!raw) return res.status(404).json({ ok: false, message: 'Noch kein Guthaben-Snapshot vorhanden.' });
  res.json(raw);
});

// Live-Abfrage (kein DB-Cache) der Menü-Details für einen Tag+Menülinie, um
// herauszufinden ob/wie die nicht gewählte Alternative über die API erreichbar ist.
// Beispiel: /api/debug/menu-details/2026-08-24/MENU_2
router.get('/debug/menu-details/:date/:menuLine', wrap(async (req, res) => {
  try {
    const dateObj = new Date(`${req.params.date}T00:00:00`);
    const data = await withClient((client) => client.getMenuDetails(formatYYYYMMDD(dateObj), req.params.menuLine));
    res.json(data);
  } catch (err) {
    res.status(502).json({ ok: false, message: err.message });
  }
}));

router.get('/debug/menuplan-links/:n/:e', wrap(async (req, res) => {
  try {
    const data = await withClient((client) => client.getMenuplanLinks(req.params.n, req.params.e));
    res.json(data);
  } catch (err) {
    res.status(502).json({ ok: false, message: err.message });
  }
}));

module.exports = router;
