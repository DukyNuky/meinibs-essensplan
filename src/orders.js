'use strict';

const db = require('./db');
const { isTooLate } = require('./absences');
const { createClient, runSync } = require('./sync');
const { extractDateString, deriveDay } = require('./extract');
const { shortDish } = require('./ingredients');
const { isoWeek, isoWeekYear } = require('./dateUtils');
const { todayInSchoolTimezone, formatDayDE } = require('./tz');

const running = new Map();

const answer = (ok, message, cancelled = false) => ({ ok, cancelled, message });
const BY_HAND = 'Bitte selbst auf https://meinibs.de/ nachsehen.';

/** Dieselbe Bedingung, unter der die meinibs-Seite das Abbestellen anbietet. */
const isCancelable = (item) => item.disableOrdering === false && !item.changeOnly && !item.disableRemoval;

async function orderedItems(client, date) {
  const day = new Date(`${date}T12:00:00`);
  const items = (await client.getOrderPlaceholders(isoWeekYear(day), isoWeek(day)))?.orderPlaceholder;
  if (!Array.isArray(items)) throw new Error('Antwort ohne Bestelldaten');
  return items.filter((i) => extractDateString(i) === date && i.orderPlaced === true);
}

async function cancelOnce(date, getClient, sync) {
  const label = formatDayDE(date);
  let client;
  let items;
  try {
    client = await getClient();
    items = await orderedItems(client, date);
  } catch (err) {
    console.error('[abbestellen] Stand nicht lesbar:', err.message);
    return answer(false, `⚠️ meinibs ist gerade nicht erreichbar, ${label} ist nicht abbestellt. ${BY_HAND}`);
  }
  if (!items.length) {
    await sync().catch(() => {});
    return answer(true, `Für ${label} ist nichts (mehr) bestellt.`);
  }
  if (!items.every(isCancelable)) {
    return answer(false, `⚠️ meinibs lässt das Abbestellen für ${label} nicht mehr zu.`);
  }

  const dish = shortDish(deriveDay(items).dishNames[0] || 'Essen');
  let left;
  try {
    for (const item of items) await client.cancelOrder(date.replaceAll('-', ''), item.menuLine);
  } catch (err) {
    // Kann trotzdem angekommen sein - entscheidend ist, was meinibs danach anzeigt.
    console.error('[abbestellen] Fehler von meinibs:', err.message);
  }
  try {
    left = await orderedItems(client, date);
  } catch (err) {
    console.error('[abbestellen] Kontrolle fehlgeschlagen:', err.message);
    return answer(false, `⚠️ Unklar, ob ${label} abbestellt ist: meinibs antwortet nicht. ${BY_HAND}`);
  }
  await sync().catch(() => {}); // aktualisiert Anzeige und Guthaben
  if (left.length) return answer(false, `⚠️ Abbestellen hat nicht geklappt, ${label} (${dish}) ist noch bestellt. ${BY_HAND}`);
  return answer(true, `✅ Abbestellt: ${label} ${dish}`, true);
}

/**
 * Bestellt das Essen eines Fehltags bei meinibs ab und kontrolliert das Ergebnis
 * dort. Nur für Fehltage, damit über die offenen Wege für Home Assistant niemand
 * beliebige Essen abbestellen kann. Zwei gleichzeitige Klicks teilen einen Lauf.
 */
async function cancelDay(date, { getClient = createClient, sync = runSync } = {}) {
  if (!db.getAbsences(todayInSchoolTimezone()).has(date)) {
    return answer(false, `⚠️ ${formatDayDE(date)} ist kein anstehender Fehltag.`);
  }
  if (isTooLate(date)) return answer(false, '⚠️ Zu spät: Abbestellen geht nur bis 8 Uhr am Essenstag.');
  if (!running.has(date)) {
    running.set(date, cancelOnce(date, getClient, sync).finally(() => running.delete(date)));
  }
  return running.get(date);
}

module.exports = { cancelDay };
