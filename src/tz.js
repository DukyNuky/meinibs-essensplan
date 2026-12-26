'use strict';

// meinibs.de ist eine deutsche Schulverpflegung - "heute"/Zeitstempel beziehen
// sich auf Europe/Berlin, nicht auf die Zeitzone des Servers (Docker-Container
// laufen standardmäßig in UTC).
const SCHOOL_TIMEZONE = 'Europe/Berlin';

function formatDateInSchoolTimezone(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SCHOOL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function todayInSchoolTimezone() {
  return formatDateInSchoolTimezone(new Date());
}

/** Minuten seit Mitternacht in Schul-Zeitzone. */
function minutesInSchoolTimezone(date = new Date()) {
  const [h, m] = new Intl.DateTimeFormat('de-DE', {
    timeZone: SCHOOL_TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date).split(':').map(Number);
  return h * 60 + m;
}

/** Rechnet mit reinen Datums-Strings (YYYY-MM-DD), unabhängig von Zeitzonen. */
function addDaysISO(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sonntag ... 6 = Samstag */
function weekdayOf(iso) {
  return new Date(`${iso}T12:00:00Z`).getUTCDay();
}

const WEEKDAY_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** "2027-01-13" -> "Mi 13.01." */
function formatDayDE(iso) {
  return `${WEEKDAY_SHORT[weekdayOf(iso)]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
}

function isISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

module.exports = {
  minutesInSchoolTimezone,
  addDaysISO,
  weekdayOf,
  formatDayDE,
  isISODate,
  SCHOOL_TIMEZONE,
  formatDateInSchoolTimezone,
  todayInSchoolTimezone,
};
