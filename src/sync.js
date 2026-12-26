'use strict';

const { MeinibsClient } = require('./meinibsClient');
const { weeksBetween, isoWeekRange } = require('./dateUtils');
const { extractDateString, extractBalance, deriveDay } = require('./extract');
const db = require('./db');

let running = null;

// Vorsichtshalber deduplizieren, falls sich Wochen-Abfragen überschneiden - rein
// kosmetisch (dishNames wird ohnehin über ein Set dedupliziert), aber unnötiger
// Ballast in raw_json.
function dedupeItems(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Umgebungsvariable ${name} fehlt (siehe .env.example).`);
  return v;
}

async function createClient() {
  const client = new MeinibsClient({ baseUrl: requireEnv('MEINIBS_BASE_URL') });
  await client.login(requireEnv('MEINIBS_USER'), requireEnv('MEINIBS_PASSWORD'));
  return client;
}

async function syncOnce(getClient) {
  const client = await getClient();

  const today = new Date();
  const from = new Date(today);
  from.setDate(from.getDate() - Number(process.env.SYNC_WEEKS_BACK || 8) * 7);
  const to = new Date(today);
  to.setDate(to.getDate() + Number(process.env.SYNC_WEEKS_FORWARD || 2) * 7);

  const weeks = weeksBetween(from, to);
  const syncedAt = new Date().toISOString();
  let itemsSeen = 0;

  // Items nach Datum gruppieren - ein Tag kann mehrere Einträge haben (gewähltes
  // Menü + nicht gewählte Alternative(n) je Menülinie). order_placeholders liefert
  // pro Menülinie ein Item mit orderPlaced (gewählt?) und disableOrdering (noch
  // änderbar?) - live über Browser-DevTools bestätigt.
  const itemsByDate = new Map();
  const fetchedRanges = [];
  let lastError = null;
  for (const { isoYear, isoWeek } of weeks) {
    let items;
    try {
      items = (await client.getOrderPlaceholders(isoYear, isoWeek))?.orderPlaceholder;
      if (!Array.isArray(items)) throw new Error('Antwort ohne Bestelldaten');
    } catch (err) {
      // Einzelne Wochen dürfen fehlschlagen, ihre gespeicherten Tage bleiben dann
      // unangetastet (sie landen nicht in fetchedRanges).
      lastError = err;
      continue;
    }
    fetchedRanges.push(isoWeekRange(isoYear, isoWeek));
    for (const item of items) {
      itemsSeen += 1;
      const date = extractDateString(item);
      if (!date) continue;
      if (!itemsByDate.has(date)) itemsByDate.set(date, []);
      itemsByDate.get(date).push(item);
    }
  }

  if (!fetchedRanges.length) {
    throw new Error(`meinibs hat keine einzige Woche geliefert (${lastError?.message}). Gespeicherte Daten bleiben erhalten.`);
  }
  if (!itemsByDate.size && fetchedRanges.some((r) => db.countMealDays(r.from, r.to) > 0)) {
    throw new Error('meinibs hat nur leere Wochen geliefert. Gespeicherte Daten bleiben erhalten.');
  }

  const days = [];
  for (const [date, rawItems] of itemsByDate) {
    const items = dedupeItems(rawItems);
    const derived = deriveDay(items);
    if (!derived.dishNames.length && !derived.alternatives.length && !derived.holiday) continue;
    days.push({ date, ...derived, rawJson: items, syncedAt });
  }
  db.replaceMealDays(fetchedRanges, days);

  try {
    const prepaid = await client.getPrepaidStatus();
    db.insertBudgetSnapshot({ fetchedAt: syncedAt, balance: extractBalance(prepaid), rawJson: prepaid });
  } catch {
    // Guthaben ist nice-to-have und darf den restlichen Sync nicht zum Scheitern bringen.
  }

  const failed = weeks.length - fetchedRanges.length;
  return `${fetchedRanges.length} Wochen geprüft, ${itemsSeen} Einträge gesehen, ${days.length} Tage gespeichert.${
    failed ? ` ${failed} Wochen nicht erreichbar.` : ''
  }`;
}

/**
 * Zieht die Bestellungen für den konfigurierten Zeitraum und speichert sie.
 * Läuft schon ein Sync, wird auf dessen Ergebnis gewartet.
 */
function runSync(getClient = createClient) {
  if (running) return running;
  const logId = db.logSyncStart();
  running = syncOnce(getClient)
    .then(
      (message) => {
        db.logSyncFinish(logId, true, message);
        return { ok: true, message };
      },
      (err) => {
        db.logSyncFinish(logId, false, err.message);
        throw err;
      }
    )
    .finally(() => {
      running = null;
    });
  return running;
}

/**
 * Sorgt dafür, dass die Daten höchstens maxAgeMinutes alt sind. Liefert false,
 * wenn das nicht gelang - dann gilt der letzte bekannte Stand.
 */
async function ensureFresh(maxAgeMinutes, sync = runSync) {
  const last = db.getLastSuccessfulSync();
  if (last && Date.now() - new Date(last.finished_at).getTime() < maxAgeMinutes * 60000) return true;
  try {
    await sync();
    return true;
  } catch (err) {
    console.error('[sync] Auffrischen fehlgeschlagen:', err.message);
    return false;
  }
}

module.exports = { runSync, ensureFresh, createClient };
