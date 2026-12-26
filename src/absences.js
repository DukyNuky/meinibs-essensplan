'use strict';

const db = require('./db');
const { listDays } = require('./insights');
const { shortDish } = require('./ingredients');
const { ensureFresh } = require('./sync');
const { todayInSchoolTimezone, minutesInSchoolTimezone, addDaysISO, weekdayOf, formatDayDE, isISODate } = require('./tz');

// Nur wer über Mittag fehlt, braucht kein Essen - eine verspätete erste Stunde
// soll keinen Abbestell-Hinweis auslösen.
const LUNCH_FROM = 12 * 60;
const LUNCH_TO = 13 * 60 + 30;
// Bis dahin muss das Essen für denselben Tag abbestellt sein.
const CANCEL_UNTIL = 8 * 60;

function toMinutes(time, fallback) {
  const m = String(time ?? '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

/** Schultage (Mo-Fr), an denen eine Abwesenheit die Mittagszeit überdeckt. */
function lunchDates({ start_date: start, end_date: end, start_time: startTime, end_time: endTime }) {
  if (!isISODate(start) || !isISODate(end) || end < start || end > addDaysISO(start, 366)) return [];
  const dates = [];
  for (let d = start; d <= end; d = addDaysISO(d, 1)) {
    if (weekdayOf(d) === 0 || weekdayOf(d) === 6) continue;
    const from = d === start ? toMinutes(startTime, 0) : 0;
    const to = d === end ? toMinutes(endTime, 24 * 60) : 24 * 60;
    if (from < LUNCH_TO && to > LUNCH_FROM) dates.push(d);
  }
  return dates;
}

function storeUntisAbsences({ from, to, absences }) {
  const dates = new Set(absences.flatMap(lunchDates).filter((d) => d >= from && d <= to));
  db.replaceAbsences('untis', from, to, [...dates]);
}

/**
 * Fehltage ab heute, für die noch Essen bestellt ist. Nach dem Mittagessen ist
 * der heutige Tag erledigt.
 */
function orderedAbsentDays() {
  const today = todayInSchoolTimezone();
  const from = minutesInSchoolTimezone() < LUNCH_TO ? today : addDaysISO(today, 1);
  const absences = db.getAbsences(from);
  if (!absences.size) return [];
  return listDays(from, [...absences.keys()].pop())
    .filter((d) => absences.has(d.date) && d.dishNames.length)
    .reverse()
    .map((d) => ({
      date: d.date,
      dish: shortDish(d.dishNames[0]),
      cancelable: d.canChangeOrder && !isTooLate(d.date),
    }));
}

/** Für heute ist nach 8 Uhr nichts mehr zu machen. */
function isTooLate(date) {
  return date === todayInSchoolTimezone() && minutesInSchoolTimezone() >= CANCEL_UNTIL;
}

/**
 * Prüft, ob für einen Fehltag Essen abbestellt werden muss. Vorher wird der
 * Bestellstand aufgefrischt: eng getaktet, wenn etwas bestellt ist, sonst selten.
 */
async function checkAbsences(refresh = ensureFresh) {
  const upcoming = db.getAbsences(todayInSchoolTimezone());
  const alerted = db.getAlertedDates();
  const relevant = (date) => !alerted.has(date) && !isTooLate(date);
  if (![...upcoming.keys()].some(relevant)) return { alert: false, days: [], message: null, keyboard: [] };

  const hasNew = orderedAbsentDays().some((d) => relevant(d.date));
  const fresh = await refresh(hasNew ? 5 : 180);
  const days = orderedAbsentDays().filter((d) => relevant(d.date));
  if (!days.length) return { alert: false, days: [], message: null, keyboard: [] };

  const lines = ['🤒 Matheo ist abwesend gemeldet, aber es ist Essen bestellt:'];
  for (const d of days) {
    lines.push(`• ${formatDayDE(d.date)} ${d.dish}${d.cancelable ? '' : ' (Bestellschluss laut meinibs vorbei)'}`);
  }
  if (days.some((d) => d.cancelable)) lines.push('\nBitte bis 8 Uhr am Essenstag abbestellen, hier per Knopf oder auf https://meinibs.de/');
  if (!fresh) lines.push('\nmeinibs war gerade nicht erreichbar, das ist der letzte bekannte Stand.');
  return { alert: true, days, message: lines.join('\n'), keyboard: cancelKeyboard(days) };
}

/** Knöpfe für Telegram, eine Zeile je Tag; HA gibt den Befehl an /ha/cancel weiter. */
function cancelKeyboard(days) {
  return [
    ...days
      .filter((d) => d.cancelable)
      .map((d) => [[`🚫 ${formatDayDE(d.date)} abbestellen`, `/essen_abbestellen ${d.date}`]]),
    // Immer dabei, damit Home Assistant nie eine leere Liste an Telegram schickt.
    [['meinibs öffnen', 'https://meinibs.de/']],
  ];
}

/** Dieselben Knöpfe für die abendliche Erinnerung. */
const pendingCancelKeyboard = () => cancelKeyboard(orderedAbsentDays());

module.exports = { lunchDates, storeUntisAbsences, checkAbsences, orderedAbsentDays, pendingCancelKeyboard, isTooLate };
