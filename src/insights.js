'use strict';

const db = require('./db');
const { normalizeDishName } = require('./normalize');
const { isPlaceholderName } = require('./extract');
const { groupsOf, splitDish, shortDish, GROUPS } = require('./ingredients');
const { todayInSchoolTimezone, minutesInSchoolTimezone, addDaysISO, weekdayOf, formatDayDE } = require('./tz');

const SCORE = { good: 1, neutral: 0, bad: -1 };
// Ab wann das Essen eines Tages als serviert gilt und bewertet werden kann.
const SERVED_AFTER_MINUTES = 11 * 60 + 30;
// So viele Tage zurück lohnt das Nachholen noch - danach erinnert sich niemand.
const OPEN_DAYS_BACK = 35;

const STICKERS = [
  [1, '🌱', 'Erste Bewertung'], [5, '🍪', '5 Essen'], [10, '🍕', '10 Essen'], [20, '🚀', '20 Essen'],
  [30, '🦖', '30 Essen'], [40, '⚽', '40 Essen'], [50, '🦅', '50 Essen'], [75, '🐉', '75 Essen'],
  [100, '🏆', '100 Essen'], [150, '👑', '150 Essen'],
];
const STREAK_STICKERS = [[3, '🔥', '3 in Folge'], [5, '⚡', '5 in Folge'], [10, '🌟', '10 in Folge'], [20, '💎', '20 in Folge']];

function parseDay(row) {
  return {
    date: row.date,
    dishNames: JSON.parse(row.dish_names || '[]').filter((n) => !isPlaceholderName(n)),
    alternatives: JSON.parse(row.alternatives_json || '[]').filter((n) => !isPlaceholderName(n)),
    canChangeOrder: !!row.can_change_order,
    holiday: row.holiday || null,
    price: row.price ?? null,
    syncedAt: row.synced_at,
  };
}

function listDays(from, to) {
  return db.listMealDays({ from, to }).map(parseDay);
}

function isServed(date) {
  const today = todayInSchoolTimezone();
  return date < today || (date === today && minutesInSchoolTimezone() >= SERVED_AFTER_MINUTES);
}

/**
 * Alle Tage, an denen Matheo wirklich gegessen hat, neueste zuerst: bestellt,
 * serviert, nicht gefehlt und nicht als "nicht gegessen" markiert. Eine
 * vorhandene Bewertung schlägt eine Fehlzeit (z.B. erst nach dem Essen heim).
 */
function eatenDays() {
  const days = listDays('0000-01-01', todayInSchoolTimezone()).filter((d) => d.dishNames.length && isServed(d.date));
  const ratings = db.getRatingsForDates(days.map((d) => d.date));
  const absences = db.getAbsences();
  const skipped = db.getSkippedDates();
  return days
    .map((d) => ({ ...d, rating: ratings.get(d.date)?.rating || null }))
    .filter((d) => d.rating || (!absences.has(d.date) && !skipped.has(d.date)));
}

function openRatings(eaten = eatenDays()) {
  const since = addDaysISO(todayInSchoolTimezone(), -OPEN_DAYS_BACK);
  return eaten
    .filter((d) => !d.rating && d.date >= since)
    .map((d) => ({ date: d.date, dishNames: d.dishNames, short: shortDish(d.dishNames[0]) }));
}

/** Bewertete Essen in Folge. Das heutige zählt erst, wenn es bewertet ist. */
function rewards(eaten = eatenDays()) {
  const today = todayInSchoolTimezone();
  const rated = eaten.filter((d) => d.rating).length;
  const counted = eaten.filter((d) => d.rating || d.date !== today);
  const firstOpen = counted.findIndex((d) => !d.rating);
  const streak = firstOpen === -1 ? counted.length : firstOpen;
  let best = 0;
  let run = 0;
  for (const d of counted) {
    run = d.rating ? run + 1 : 0;
    best = Math.max(best, run);
  }
  const earned = (list, n) => list.filter(([min]) => n >= min).map(([, emoji, label]) => ({ emoji, label }));
  const next = STICKERS.find(([min]) => rated < min);
  return {
    rated,
    streak,
    best,
    stickers: [...earned(STICKERS, rated), ...earned(STREAK_STICKERS, best)],
    next: next ? { emoji: next[1], missing: next[0] - rated } : null,
  };
}

/** Was Matheo mag: Wertung je Gericht und je Zutaten-Gruppe. */
function buildTaste(eaten = eatenDays()) {
  const dishes = new Map();
  const groups = new Map();
  const add = (map, key, rating) => {
    const e = map.get(key) || { good: 0, neutral: 0, bad: 0 };
    e[rating] += 1;
    map.set(key, e);
  };
  let sum = 0;
  let count = 0;
  for (const day of eaten) {
    if (!day.rating) continue;
    sum += SCORE[day.rating];
    count += 1;
    for (const name of day.dishNames) {
      add(dishes, normalizeDishName(splitDish(name).main), day.rating);
      for (const g of groupsOf(name)) add(groups, g.key, day.rating);
    }
  }
  return { dishes, groups, average: count ? sum / count : 0 };
}

const total = (e) => e.good + e.neutral + e.bad;

/** Schätzt, wie gut ein Gericht ankommt (-1 bis 1), mit Begründung. */
function scoreDish(name, taste) {
  // Wenige Bewertungen zählen nur vorsichtig: zwei gedachte Durchschnitts-
  // Bewertungen ziehen den Wert Richtung Mitte.
  const smooth = (e, weight) => (e.good - e.bad + taste.average * weight) / (total(e) + weight);
  const exact = taste.dishes.get(normalizeDishName(splitDish(name).main));
  const parts = groupsOf(name)
    .map((g) => ({ ...g, stats: taste.groups.get(g.key) }))
    .filter((g) => g.stats && total(g.stats) >= 2)
    .map((g) => ({ ...g, score: smooth(g.stats, 2) }));
  const groupScore = parts.length ? parts.reduce((s, p) => s + p.score, 0) / parts.length : null;
  if (exact) {
    const own = smooth(exact, 0.5);
    const icon = exact.good > exact.bad ? '👍' : exact.bad > exact.good ? '👎' : '😐';
    return { score: groupScore === null ? own : own * 0.75 + groupScore * 0.25, reason: `schon bewertet: ${icon}` };
  }
  if (groupScore === null) return { score: null, reason: null };
  // Begründet wird mit der beliebtesten Gruppe - und nur, wenn sie wirklich beliebt ist.
  const best = [...parts].sort((a, b) => b.score - a.score)[0];
  const { good, neutral, bad } = best.stats;
  if (good <= bad + neutral / 2) return { score: groupScore, reason: null };
  return { score: groupScore, reason: `${best.label}: ${good}× 👍 ${neutral}× 😐 ${bad}× 👎` };
}

/** Empfiehlt eins von mehreren Gerichten oder null, wenn es keinen klaren Favoriten gibt. */
function recommend(names, taste) {
  if (names.length < 2) return null;
  const scored = names.map((dish) => ({ dish, ...scoreDish(dish, taste) })).filter((s) => s.score !== null);
  if (scored.length < 2) return null;
  scored.sort((a, b) => b.score - a.score);
  // Ein Tipp braucht klaren Vorsprung und einen guten Grund, nicht nur "weniger schlecht".
  if (scored[0].score - scored[1].score < 0.15 || !scored[0].reason || scored[0].score <= 0) return null;
  return { dish: scored[0].dish, short: shortDish(scored[0].dish), reason: scored[0].reason };
}

function budgetOutlook() {
  const latest = db.getLatestBudget();
  if (!latest) return null;
  const today = todayInSchoolTimezone();
  const priced = listDays('0000-01-01', addDaysISO(today, 60)).filter((d) => d.price > 0);
  const recent = priced.slice(0, 10);
  const mealPrice = recent.length ? recent.reduce((s, d) => s + d.price, 0) / recent.length : null;
  const mealsLeft = mealPrice && typeof latest.balance === 'number' ? Math.max(0, Math.floor(latest.balance / mealPrice)) : null;
  const warnBelow = Number(db.getSetting('budget_warn_meals') ?? 4);
  const months = new Map();
  for (const d of priced) {
    if (d.date > today) continue;
    const m = months.get(d.date.slice(0, 7)) || { month: d.date.slice(0, 7), cost: 0, meals: 0 };
    m.cost = Math.round((m.cost + d.price) * 100) / 100;
    m.meals += 1;
    months.set(m.month, m);
  }
  return {
    ...latest,
    mealPrice: mealPrice === null ? null : Math.round(mealPrice * 100) / 100,
    mealsLeft,
    warnBelow,
    low: mealsLeft !== null && mealsLeft < warnBelow,
    months: [...months.values()].slice(0, 6).reverse(),
  };
}

/** Kommende Schultage mit echtem Menü, noch offener Bestellung und ohne Auswahl. */
function missingOrders(from, to) {
  const absences = db.getAbsences(from);
  const taste = buildTaste();
  return listDays(from, to)
    .filter((d) => !d.dishNames.length && d.alternatives.length && d.canChangeOrder && !d.holiday && !absences.has(d.date))
    .reverse()
    .map((d) => ({ date: d.date, options: d.alternatives, recommendation: recommend(d.alternatives, taste) }));
}

/**
 * Text der abendlichen Bestell-Erinnerung oder null. Sonntags für die ganze
 * Woche, sonst nur für morgen - damit sie nicht zur Dauerberieselung wird.
 */
function orderReminder(today = todayInSchoolTimezone()) {
  const tomorrow = addDaysISO(today, 1);
  const until = weekdayOf(today) === 0 ? addDaysISO(today, 5) : tomorrow;
  const lines = [];
  const missing = missingOrders(tomorrow, until);
  if (missing.length) {
    lines.push('🍽️ Für Matheo ist noch kein Essen bestellt:');
    for (const m of missing) {
      lines.push(`\n${formatDayDE(m.date)}`);
      for (const o of m.options) lines.push(`• ${splitDish(o).main}${m.recommendation?.dish === o ? ' ⭐' : ''}`);
      if (m.recommendation) lines.push(`Tipp: ${m.recommendation.short} (${m.recommendation.reason})`);
    }
  }
  const absences = db.getAbsences(tomorrow);
  const stillOrdered = listDays(tomorrow, until).filter((d) => d.dishNames.length && d.canChangeOrder && absences.has(d.date));
  if (stillOrdered.length) {
    if (lines.length) lines.push('');
    lines.push('🤒 Matheo ist abwesend gemeldet, das Essen ist aber noch bestellt:');
    for (const d of stillOrdered.reverse()) lines.push(`• ${formatDayDE(d.date)} ${shortDish(d.dishNames[0])}`);
  }
  if (!lines.length) return null;
  return `${lines.join('\n')}\n\nhttps://meinibs.de/`;
}

function stats() {
  const eaten = eatenDays();
  const taste = buildTaste(eaten);
  const count = (r) => eaten.filter((d) => d.rating === r).length;
  const byDish = new Map();
  for (const day of eaten) {
    for (const name of day.dishNames) {
      const key = normalizeDishName(splitDish(name).main);
      const e = byDish.get(key) || { name: splitDish(name).main, occurrences: 0, good: 0, neutral: 0, bad: 0 };
      e.occurrences += 1;
      if (day.rating) e[day.rating] += 1;
      byDish.set(key, e);
    }
  }
  const dishes = [...byDish.values()];
  const lead = (d) => d.good - d.bad;
  return {
    totalDays: eaten.length,
    good: count('good'),
    neutral: count('neutral'),
    bad: count('bad'),
    unrated: eaten.filter((d) => !d.rating).length,
    mostRepeated: dishes.filter((d) => d.occurrences >= 2).sort((a, b) => b.occurrences - a.occurrences).slice(0, 5),
    mostLoved: dishes.filter((d) => lead(d) > 0).sort((a, b) => lead(b) - lead(a)).slice(0, 5),
    mostDisliked: dishes.filter((d) => lead(d) < 0).sort((a, b) => lead(a) - lead(b)).slice(0, 5),
    groups: GROUPS.filter((g) => taste.groups.has(g.key))
      .map((g) => ({ label: g.label, emoji: g.emoji, ...taste.groups.get(g.key) }))
      .sort((a, b) => total(b) - total(a)),
  };
}

module.exports = {
  listDays, isServed, eatenDays, openRatings, rewards, buildTaste, recommend,
  budgetOutlook, missingOrders, orderReminder, stats,
};
