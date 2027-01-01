'use strict';

const daysEl = document.getElementById('days');
const template = document.getElementById('dayCardTemplate');
const lastSyncEl = document.getElementById('lastSync');
const weekRangeEl = document.getElementById('weekRange');
const prevWeekBtn = document.getElementById('prevWeek');
const nextWeekBtn = document.getElementById('nextWeek');
const todayBtn = document.getElementById('todayBtn');

const WEEKDAYS = [
  { key: 'mon', name: 'Montag', emoji: '🌟' },
  { key: 'tue', name: 'Dienstag', emoji: '🌈' },
  { key: 'wed', name: 'Mittwoch', emoji: '🌻' },
  { key: 'thu', name: 'Donnerstag', emoji: '🚀' },
  { key: 'fri', name: 'Freitag', emoji: '🎉' },
];

function todayLocal() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function getMonday(date) {
  const d = new Date(date);
  const day = d.getDay(); // 0=So..6=Sa
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function toISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatShort(date) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${dd}.${mm}.`;
}

function makeChooseLink(label) {
  const link = document.createElement('a');
  link.href = 'https://meinibs.de/';
  link.target = '_blank';
  link.rel = 'noopener';
  link.className = 'choose-link';
  link.textContent = label;
  return link;
}

// Fehlermeldungen als eigener Hinweis: alert() zeigt die Android-App nicht an.
const toastEl = document.getElementById('toast');
let toastTimer;
function toast(text) {
  clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401) loadParent(); // z.B. PIN woanders geändert
  if (!res.ok || data?.ok === false) throw new Error(data?.message || `HTTP ${res.status}`);
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TAGS = ['😋 richtig lecker', '🤏 zu wenig', '🥶 kalt', '🧂 komisch gewürzt', '🫠 matschig', '🍽️ nicht aufgegessen'];

/** Schnellgründe zum Antippen. onChange bekommt die aktuelle Auswahl. */
function renderTags(container, selected, onChange) {
  const chosen = new Set(selected);
  container.innerHTML = '';
  for (const tag of TAGS) {
    const btn = el('button', 'tag', tag);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', chosen.has(tag));
    btn.addEventListener('click', () => {
      if (!chosen.delete(tag)) chosen.add(tag);
      btn.setAttribute('aria-pressed', chosen.has(tag));
      onChange([...chosen]);
    });
    container.appendChild(btn);
  }
}

function fillDish(container, dishes) {
  for (const d of dishes) {
    container.appendChild(el('div', 'dish-main', `${(d.emojis || []).slice(0, 2).join('')} ${d.main}`.trim()));
    if (d.side) container.appendChild(el('div', 'dish-side', d.side));
  }
}

const RATING_ICONS = { good: '👍', neutral: '😐', bad: '👎' };

// Kurzinfo zu früheren Vorkommen eines Gerichts: bevorzugt das letzte bewertete
// Vorkommen, sonst einfach das letzte.
function describePrior(priorDates) {
  if (!priorDates || !priorDates.length) return null;
  const rated = priorDates.find((p) => p.rating);
  const dateText = (p) => formatShort(new Date(p.date + 'T00:00:00'));
  if (!rated) return `🔁 gab's schon am ${dateText(priorDates[0])} (nicht bewertet)`;
  const commentText = rated.comment ? ` „${rated.comment}"` : '';
  return `${RATING_ICONS[rated.rating]} am ${dateText(rated)}${commentText}`;
}

function isoWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}

let currentMonday = getMonday(todayLocal());

function renderWeekLabel() {
  const friday = addDays(currentMonday, 4);
  weekRangeEl.textContent = `KW ${isoWeekNumber(currentMonday)} · ${formatShort(currentMonday)}–${formatShort(friday)}${friday.getFullYear()}`;
}

async function loadWeek() {
  renderWeekLabel();
  const from = toISO(currentMonday);
  const to = toISO(addDays(currentMonday, 4));
  let meals;
  try {
    meals = await api(`/meals?from=${from}&to=${to}`);
  } catch (err) {
    toast(`⚠️ Woche nicht geladen: ${err.message}`);
    return;
  }
  // Inzwischen weitergeblättert? Dann gehört diese Antwort nicht mehr auf den Schirm.
  if (from !== toISO(currentMonday)) return;
  const byDate = new Map(meals.map((m) => [m.date, m]));
  renderWeek(byDate);
}

function renderWeek(byDate) {
  daysEl.innerHTML = '';
  const today = toISO(todayLocal());
  WEEKDAYS.forEach((wd, i) => {
    const date = addDays(currentMonday, i);
    const iso = toISO(date);
    const meal = byDate.get(iso) || {
      date: iso,
      dishNames: [],
      dishes: [],
      tags: [],
      alternatives: [],
      canChangeOrder: false,
      rating: null,
      comment: null,
      repeats: [],
    };
    daysEl.appendChild(renderDayCard(wd, iso, meal, iso === today));
  });
}

function renderDayCard(weekday, iso, meal, isToday) {
  const node = template.content.cloneNode(true);
  const card = node.querySelector('.day-card');
  card.style.setProperty('--day-color', `var(--${weekday.key})`);
  if (isToday) card.classList.add('is-today');

  node.querySelector('.weekday-emoji').textContent = weekday.emoji;
  node.querySelector('.weekday-name').textContent = weekday.name;
  node.querySelector('.day-date').textContent = formatShort(new Date(iso + 'T00:00:00'));

  const dishEl = node.querySelector('.dish-names');
  const hasMeal = meal.dishNames && meal.dishNames.length;
  const isFuture = iso > toISO(todayLocal());
  // Vergangene Tage lassen sich nicht mehr ändern, auch wenn der letzte Sync das noch dachte.
  const canChange = meal.canChangeOrder && iso >= toISO(todayLocal());
  if (hasMeal) {
    fillDish(dishEl, meal.dishes);
  } else if (meal.holiday) {
    card.classList.add('is-empty');
    dishEl.textContent = `🏖️ ${meal.holiday}`;
    dishEl.classList.add('no-meal');
  } else {
    card.classList.add('is-empty');
    if (isFuture) card.classList.add('is-future');
    dishEl.textContent = canChange ? 'noch nichts ausgewählt' : 'kein Essen bestellt';
    dishEl.classList.add('no-meal');
  }
  const badgeContainer = node.querySelector('.repeat-badges');
  if (meal.absent) badgeContainer.appendChild(el('div', 'repeat-badge absent-badge', '🤒 abwesend gemeldet'));
  if (meal.recommendation) {
    const tip = node.querySelector('.recommendation');
    const ordered = meal.dishNames.includes(meal.recommendation.dish);
    tip.textContent = ordered
      ? `⭐ Gute Wahl! ${meal.recommendation.reason}`
      : `⭐ Tipp: ${meal.recommendation.short} – ${meal.recommendation.reason}`;
    tip.hidden = false;
  }
  for (const repeat of meal.repeats || []) {
    const last = repeat.priorDates[0];
    if (!last) continue;
    const badge = document.createElement('div');
    badge.className = 'repeat-badge';
    const ratingIcon = RATING_ICONS[last.rating] || '';
    const commentText = last.comment ? ` „${last.comment}"` : '';
    badge.textContent = `🔁 gab's schon am ${formatShort(new Date(last.date + 'T00:00:00'))} ${ratingIcon}${commentText}`;
    badgeContainer.appendChild(badge);
  }

  // "Essen ändern/auswählen"-Link steckt im eingeklappten Alternative-Bereich
  // statt prominent neben dem Gerichtnamen zu stehen.
  const alternatives = meal.alternatives || [];
  const altSection = node.querySelector('.alt-section');
  const altToggle = node.querySelector('.alt-toggle');
  const altList = node.querySelector('.alt-list');
  if (alternatives.length || canChange) {
    const altRepeats = new Map((meal.alternativeRepeats || []).map((r) => [r.dish, r.priorDates]));
    const altRatingIcons = [];
    for (const alt of alternatives) {
      const li = document.createElement('li');
      const nameEl = document.createElement('div');
      nameEl.textContent = alt;
      li.appendChild(nameEl);
      const priorDates = altRepeats.get(alt);
      const info = describePrior(priorDates);
      if (info) {
        const infoEl = document.createElement('div');
        infoEl.className = 'alt-rating';
        infoEl.textContent = info;
        li.appendChild(infoEl);
        const rated = priorDates.find((p) => p.rating);
        if (rated) altRatingIcons.push(RATING_ICONS[rated.rating]);
      }
      altList.appendChild(li);
    }
    // Bewertungen schon am eingeklappten Toggle andeuten, damit man sie nicht übersieht.
    if (altRatingIcons.length) altToggle.textContent += ` · ${altRatingIcons.join(' ')}`;
    if (canChange) {
      const linkLi = document.createElement('li');
      linkLi.className = 'alt-link-item';
      linkLi.appendChild(makeChooseLink(hasMeal ? '🔀 Essen ändern ↗' : '🍽️ Essen auswählen ↗'));
      altList.appendChild(linkLi);
    }
    if (alternatives.length) {
      altToggle.addEventListener('click', () => altList.classList.toggle('open'));
    } else {
      // Keine Alternative bekannt, aber noch änderbar - Toggle weglassen, Link direkt zeigen.
      altToggle.remove();
      altList.classList.add('open');
    }
  } else {
    altSection.remove();
  }

  const goodBtn = node.querySelector('.thumb-good');
  const neutralBtn = node.querySelector('.thumb-neutral');
  const badBtn = node.querySelector('.thumb-bad');
  const commentInput = node.querySelector('.comment');
  const saveBtn = node.querySelector('.save-comment');

  const tagsEl = node.querySelector('.tags');
  const skipBtn = node.querySelector('.skip-btn');

  if (!hasMeal || !meal.served) {
    const row = node.querySelector('.rating-row');
    row.innerHTML = '';
    if (hasMeal) row.appendChild(el('div', 'muted future-note', '🔮 kommt noch – bewerten sobald es serviert wurde'));
    else row.remove();
    return card;
  }

  const thumbBtns = [goodBtn, neutralBtn, badBtn];
  commentInput.value = meal.comment || '';

  const saveStatus = node.querySelector('.save-status');
  let statusTimer;
  function showStatus(text, kind) {
    clearTimeout(statusTimer);
    saveStatus.textContent = text;
    saveStatus.className = `save-status ${kind || ''}`;
    if (kind === 'ok') {
      statusTimer = setTimeout(() => {
        saveStatus.textContent = '';
        saveStatus.className = 'save-status';
      }, 2500);
    }
  }

  let tags = meal.tags || [];
  let rating = meal.rating;
  let skipped = meal.skipped;

  function updateControls() {
    thumbBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.rating === rating));
    // Gründe und Kommentar erst zeigen, wenn es etwas zu begründen gibt.
    for (const node of [tagsEl, commentInput, saveBtn]) node.hidden = !rating;
    skipBtn.hidden = !!rating;
    skipBtn.textContent = skipped ? '↩️ Doch gegessen' : 'Nicht gegessen';
  }

  async function run(action, okText) {
    const controls = [...thumbBtns, saveBtn, skipBtn];
    controls.forEach((c) => (c.disabled = true));
    showStatus('💾 Speichere…');
    try {
      await action();
      updateControls();
      showStatus(okText, 'ok');
      loadOpen();
    } catch (err) {
      showStatus(`⚠️ Nicht gespeichert: ${err.message}`, 'error');
    } finally {
      controls.forEach((c) => (c.disabled = false));
    }
  }

  const save = (value) =>
    run(async () => {
      await api(`/meals/${meal.date}/rating`, 'PUT', { rating: value, comment: commentInput.value, tags });
      rating = value;
      skipped = false;
    }, `✅ Gespeichert ${RATING_ICONS[value]}`);

  renderTags(tagsEl, tags, (next) => {
    tags = next;
    save(rating);
  });
  thumbBtns.forEach((btn) => btn.addEventListener('click', () => save(btn.dataset.rating)));
  saveBtn.addEventListener('click', () => save(rating));
  skipBtn.addEventListener('click', () =>
    run(async () => {
      await api(`/meals/${meal.date}/skip`, skipped ? 'DELETE' : 'PUT');
      skipped = !skipped;
    }, '✅ Gespeichert')
  );
  updateControls();

  return card;
}

prevWeekBtn.addEventListener('click', () => {
  currentMonday = addDays(currentMonday, -7);
  loadWeek();
});
nextWeekBtn.addEventListener('click', () => {
  currentMonday = addDays(currentMonday, 7);
  loadWeek();
});
todayBtn.addEventListener('click', () => {
  currentMonday = getMonday(todayLocal());
  loadWeek();
});

// --- Offene Bewertungen nachholen ---
const openPanel = document.getElementById('openPanel');
const rewardBar = document.getElementById('rewardBar');
let postponed = new Set();

async function loadOpen() {
  try {
    const data = await api('/open');
    renderRewards(data.rewards);
    // Älteste zuletzt: an das neueste Essen erinnert man sich am besten.
    renderOpen(data.open.filter((o) => !postponed.has(o.date)));
  } catch {
    openPanel.hidden = true;
  }
}

function renderRewards(r) {
  rewardBar.innerHTML = '';
  rewardBar.hidden = !r.rated;
  if (r.streak > 0) rewardBar.appendChild(el('span', 'streak', `🔥 ${r.streak} in Folge`));
  const stickers = el('span', 'stickers');
  for (const s of r.stickers) {
    const sticker = el('span', 'sticker', s.emoji);
    sticker.title = s.label;
    stickers.appendChild(sticker);
  }
  rewardBar.appendChild(stickers);
  if (r.next) rewardBar.appendChild(el('span', 'muted', `noch ${r.next.missing} bis ${r.next.emoji}`));
}

function renderOpen(open) {
  openPanel.innerHTML = '';
  openPanel.hidden = !open.length;
  if (!open.length) return;
  const meal = open[0];
  const date = new Date(meal.date + 'T00:00:00');
  const isToday = meal.date === toISO(todayLocal());
  const dayText = isToday ? 'heute' : `am ${date.toLocaleDateString('de-DE', { weekday: 'long' })}, ${formatShort(date)}`;

  openPanel.appendChild(el('div', 'open-count', open.length === 1 ? 'Noch 1 Essen offen' : `Noch ${open.length} Essen offen`));
  openPanel.appendChild(el('h2', 'open-question', `Wie war das Essen ${dayText}?`));
  const dish = el('div', 'open-dish');
  fillDish(dish, meal.dishes);
  openPanel.appendChild(dish);

  const buttons = el('div', 'open-thumbs');
  const actions = el('div', 'open-actions');
  const submit = async (action, after) => {
    openPanel.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await action();
      after();
    } catch (err) {
      toast(`⚠️ Nicht gespeichert: ${err.message}`);
      openPanel.querySelectorAll('button').forEach((b) => (b.disabled = false));
    }
  };
  const nextMeal = () => {
    loadOpen();
    loadWeek();
  };

  for (const [rating, label] of [['good', 'gut'], ['neutral', 'mittel'], ['bad', 'nicht gut']]) {
    const btn = el('button', `open-thumb thumb-${rating}`);
    btn.append(el('span', 'icon', RATING_ICONS[rating]), el('span', '', label));
    btn.addEventListener('click', () =>
      submit(
        () => api(`/meals/${meal.date}/rating`, 'PUT', { rating }),
        () => askWhy(meal, rating, nextMeal)
      )
    );
    buttons.appendChild(btn);
  }
  const skip = el('button', 'link-btn', 'Nicht gegessen');
  skip.addEventListener('click', () => submit(() => api(`/meals/${meal.date}/skip`, 'PUT'), nextMeal));
  const later = el('button', 'link-btn', 'Weiß nicht mehr / später');
  later.addEventListener('click', () => {
    postponed.add(meal.date);
    loadOpen();
  });
  actions.append(skip, later);
  openPanel.append(buttons, actions);
}

/** Nach der Bewertung (schon gespeichert) optional nach dem Grund fragen. */
function askWhy(meal, rating, done) {
  openPanel.innerHTML = '';
  openPanel.appendChild(el('div', 'open-count', `✅ Gespeichert ${RATING_ICONS[rating]}`));
  openPanel.appendChild(el('h2', 'open-question', 'Magst du sagen, warum?'));
  let tags = [];
  const box = el('div', 'tags');
  renderTags(box, tags, (next) => (tags = next));
  const nextBtn = el('button', 'primary-btn', 'Weiter');
  nextBtn.addEventListener('click', async () => {
    nextBtn.disabled = true;
    try {
      if (tags.length) await api(`/meals/${meal.date}/rating`, 'PUT', { rating, tags });
      done();
    } catch (err) {
      toast(`⚠️ Nicht gespeichert: ${err.message}`);
      nextBtn.disabled = false;
    }
  });
  openPanel.append(box, nextBtn);
}

// --- Tabs ---
function showTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  pinForm.hidden = true;
  if (name === 'stats') loadStats();
}
document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => showTab(btn.dataset.tab));
});

// --- Elternbereich ---
const parentTab = document.getElementById('parentTab');
const parentLock = document.getElementById('parentLock');
const pinForm = document.getElementById('pinForm');
const pinInput = document.getElementById('pinInput');
const pinStatus = document.getElementById('pinStatus');

/** Eltern sehen ihren Tab, alle anderen nur das Schloss für die PIN. */
async function loadParent() {
  let state;
  try {
    state = await api('/parent');
  } catch {
    return; // ohne Verbindung nichts umschalten
  }
  parentTab.hidden = !state.parent;
  parentLock.hidden = state.parent;
  if (state.parent) renderParent(state);
  else if (parentTab.classList.contains('active')) showTab('week');
}

function renderParent({ pinSet, model, byDevice, devices }) {
  let info = 'Offen auf diesen Handys, überall sonst mit PIN:';
  if (!devices.length && !pinSet) info = '⚠️ Weder Handy noch PIN eingetragen, deshalb sieht jeder diesen Bereich.';
  else if (!pinSet) info = 'Nur auf diesen Handys sichtbar. Mit einer PIN geht es auch auf anderen Geräten:';
  document.getElementById('parentInfo').textContent = info;
  const list = document.getElementById('parentDevices');
  list.innerHTML = '';
  if (!devices.length) list.appendChild(el('li', 'muted', 'Noch kein Handy eingetragen'));
  for (const d of devices) {
    const li = el('li');
    const remove = el('button', 'link-btn', 'Entfernen');
    remove.type = 'button';
    remove.addEventListener('click', () => saveDevices(devices.filter((x) => x !== d)));
    li.append(el('span', '', d.name === d.model ? d.model : `${d.name} (${d.model})`), remove);
    list.appendChild(li);
  }
  const add = document.getElementById('parentAddDevice');
  add.hidden = !model || byDevice;
  add.textContent = `Dieses Handy (${model}) eintragen`;
  add.onclick = () => saveDevices([...devices, { model }]);
  document.getElementById('parentLogout').hidden = !pinSet || byDevice;
}

async function saveDevices(devices) {
  try {
    await api('/parent/devices', 'PUT', { devices });
  } catch (err) {
    toast(`⚠️ Nicht gespeichert: ${err.message}`);
  }
  loadParent();
}

parentLock.addEventListener('click', () => {
  pinForm.hidden = !pinForm.hidden;
  pinStatus.textContent = '';
  pinInput.value = '';
  if (!pinForm.hidden) pinInput.focus();
});

pinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/parent/login', 'POST', { pin: pinInput.value });
    await loadParent();
    showTab('stats');
  } catch (err) {
    pinStatus.textContent = `⚠️ ${err.message}`;
    pinInput.value = '';
    pinInput.focus();
  }
});

document.getElementById('newPinForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('newPin');
  try {
    await api('/parent/pin', 'PUT', { pin: input.value });
    input.value = '';
    toast('✅ PIN gespeichert');
    loadParent();
  } catch (err) {
    toast(`⚠️ ${err.message}`);
  }
});

document.getElementById('parentLogout').addEventListener('click', async () => {
  try {
    await api('/parent/logout', 'POST');
    loadParent();
  } catch (err) {
    toast(`⚠️ ${err.message}`);
  }
});

// --- Statistik ---
function formatMoney(n) {
  if (typeof n !== 'number') return '–';
  return n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}

async function loadStats() {
  let budget, stats, lastSync, schedule, absences;
  try {
    [budget, stats, lastSync, schedule, absences] = await Promise.all(
      ['/budget', '/stats', '/sync/last', '/settings/sync-schedule', '/absences'].map((p) => api(p))
    );
  } catch (err) {
    toast(`⚠️ Elternseite nicht geladen: ${err.message}`);
    return;
  }

  document.getElementById('budgetValue').textContent = formatMoney(budget?.balance);
  document.getElementById('budgetMeals').textContent =
    typeof budget?.mealsLeft === 'number'
      ? `${budget.low ? '⚠️ ' : ''}reicht für etwa ${budget.mealsLeft} Essen zu ${formatMoney(budget.mealPrice)}`
      : '';
  document.getElementById('budgetUpdated').textContent = budget?.fetched_at
    ? `Stand: ${new Date(budget.fetched_at).toLocaleString('de-DE')}`
    : 'noch kein Guthaben-Sync';
  document.getElementById('budgetWarn').value = budget?.warnBelow ?? 4;
  renderMonths(budget?.months || []);
  renderAbsences(absences);

  const summary = document.getElementById('statsSummary');
  summary.innerHTML = '';
  for (const [num, label] of [
    [stats.totalDays, 'gegessen'],
    [`👍 ${stats.good}`, 'gut'],
    [`😐 ${stats.neutral}`, 'mittel'],
    [`👎 ${stats.bad}`, 'nicht so gut'],
    [stats.unrated, 'unbewertet'],
  ]) {
    const pill = el('div', 'stat-pill');
    pill.append(el('span', 'num', num), el('span', 'lbl', label));
    summary.appendChild(pill);
  }

  renderGroups(stats.groups);
  renderDishList('mostRepeated', stats.mostRepeated, (d) => `${d.occurrences}×`);
  renderDishList('mostLoved', stats.mostLoved, (d) => `👍 ${d.good} · 👎 ${d.bad}`);
  renderDishList('mostDisliked', stats.mostDisliked, (d) => `👍 ${d.good} · 👎 ${d.bad}`);
  renderLastSync(lastSync);

  if (schedule.custom) {
    document.getElementById('scheduleWeekday').value = String(schedule.weekday);
    document.getElementById('scheduleTime').value =
      `${String(schedule.hour).padStart(2, '0')}:${String(schedule.minute).padStart(2, '0')}`;
    document.getElementById('scheduleStatus').textContent = 'Zeitplan aktiv.';
  } else {
    document.getElementById('scheduleStatus').textContent =
      `Noch kein eigener Zeitplan gesetzt (Standard: ${schedule.cronExpr}).`;
  }
}

function renderMonths(months) {
  const list = document.getElementById('monthCosts');
  list.innerHTML = '';
  if (!months.length) list.appendChild(el('li', 'muted', 'Noch keine Preise bekannt'));
  const max = Math.max(...months.map((m) => m.cost), 1);
  for (const m of months) {
    const li = el('li');
    const label = new Date(`${m.month}-01T00:00:00`).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
    const bar = el('div', 'bar');
    const fill = el('div', 'bar-fill');
    fill.style.width = `${(m.cost / max) * 100}%`;
    bar.appendChild(fill);
    li.append(el('span', 'bar-label', label), bar, el('span', 'bar-value', `${formatMoney(m.cost)} · ${m.meals} Essen`));
    list.appendChild(li);
  }
}

function renderGroups(groups) {
  const list = document.getElementById('groupStats');
  list.innerHTML = '';
  if (!groups.length) list.appendChild(el('li', 'muted', 'Noch nicht genug Daten'));
  for (const g of groups) {
    const sum = g.good + g.neutral + g.bad;
    const li = el('li');
    const bar = el('div', 'bar');
    for (const key of ['good', 'neutral', 'bad']) {
      if (!g[key]) continue;
      const part = el('div', `bar-part ${key}`);
      part.style.width = `${(g[key] / sum) * 100}%`;
      bar.appendChild(part);
    }
    li.append(el('span', 'bar-label', `${g.emoji} ${g.label}`), bar, el('span', 'bar-value', `${g.good} / ${g.neutral} / ${g.bad}`));
    list.appendChild(li);
  }
}

// --- Fehltage ---
const absenceFrom = document.getElementById('absenceFrom');
const absenceTo = document.getElementById('absenceTo');
const absenceStatus = document.getElementById('absenceStatus');
absenceFrom.value = absenceTo.value = toISO(todayLocal());
absenceFrom.addEventListener('change', () => {
  if (absenceTo.value < absenceFrom.value) absenceTo.value = absenceFrom.value;
});

function renderAbsences({ absences, ordered }) {
  const byDate = new Map(ordered.map((o) => [o.date, o]));
  const list = document.getElementById('absenceList');
  list.innerHTML = '';
  for (const a of absences) {
    const date = new Date(a.date + 'T00:00:00');
    const order = byDate.get(a.date);
    const li = el('li');
    const day = `${date.toLocaleDateString('de-DE', { weekday: 'short' })} ${formatShort(date)}`;
    li.appendChild(el('span', '', order ? `${day} ⚠️ bestellt: ${order.dish}${order.cancelable ? '' : ' (Frist vorbei)'}` : `${day} – nichts bestellt`));
    if (order?.cancelable) li.appendChild(cancelButton(a.date));
    if (a.sources.includes('manual')) {
      const remove = el('button', 'link-btn', 'Entfernen');
      remove.addEventListener('click', async () => {
        try {
          await api(`/absences/${a.date}`, 'DELETE');
          loadStats();
          loadWeek();
        } catch (err) {
          toast(`⚠️ Nicht entfernt: ${err.message}`);
        }
      });
      li.appendChild(remove);
    } else {
      li.appendChild(el('span', 'dish-count', 'WebUntis'));
    }
    list.appendChild(li);
  }
}

/** Erster Tipp fragt nach, erst der zweite bestellt ab (confirm() zeigt die App nicht an). */
function cancelButton(date) {
  const btn = el('button', 'cancel-btn', 'Abbestellen');
  btn.type = 'button';
  let armed;
  btn.addEventListener('click', async () => {
    if (!armed) {
      btn.textContent = 'Wirklich abbestellen?';
      armed = setTimeout(() => {
        armed = null;
        btn.textContent = 'Abbestellen';
      }, 5000);
      return;
    }
    clearTimeout(armed);
    btn.disabled = true;
    btn.textContent = 'Bestelle ab…';
    absenceStatus.className = '';
    try {
      const { done, message } = await api(`/absences/${date}/cancel`, 'POST');
      absenceStatus.className = done ? '' : 'absence-alert';
      absenceStatus.textContent = message;
    } catch (err) {
      absenceStatus.textContent = `⚠️ ${err.message}`;
    }
    loadStats();
    loadWeek();
  });
  return btn;
}

document.getElementById('absenceSaveBtn').addEventListener('click', async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  absenceStatus.className = 'muted';
  absenceStatus.textContent = 'Prüfe Bestellungen…';
  try {
    const { ordered, fresh } = await api('/absences', 'POST', { from: absenceFrom.value, to: absenceTo.value });
    absenceStatus.innerHTML = '';
    if (ordered.length) {
      absenceStatus.className = 'absence-alert';
      absenceStatus.appendChild(el('div', '', `⚠️ Es ist noch Essen bestellt: ${ordered.map((o) => `${formatShort(new Date(o.date + 'T00:00:00'))} ${o.dish}`).join(', ')}`));
      if (ordered.some((o) => o.cancelable)) {
        absenceStatus.appendChild(el('div', '', 'Abbestellen geht bis 8 Uhr am Essenstag.'));
        absenceStatus.appendChild(el('div', '', 'Tippe unten beim Tag auf „Abbestellen“.'));
      } else {
        absenceStatus.appendChild(el('div', '', 'Die Frist (8 Uhr) ist leider vorbei.'));
      }
    } else {
      absenceStatus.textContent = fresh
        ? '✅ Eingetragen, es ist nichts bestellt.'
        : 'Eingetragen. Nach dem letzten bekannten Stand ist nichts bestellt.';
    }
    if (!fresh) absenceStatus.appendChild(el('div', 'muted', '⚠️ meinibs war nicht erreichbar, bitte dort selbst nachsehen.'));
    loadStats();
    loadWeek();
  } catch (err) {
    absenceStatus.textContent = `⚠️ ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('budgetWarnBtn').addEventListener('click', async () => {
  const status = document.getElementById('budgetWarnStatus');
  try {
    await api('/settings/budget-warning', 'PUT', { meals: Number(document.getElementById('budgetWarn').value) });
    status.textContent = 'Gespeichert.';
  } catch (err) {
    status.textContent = `⚠️ ${err.message}`;
  }
});

function renderDishList(elId, items, countFn) {
  const list = document.getElementById(elId);
  list.innerHTML = '';
  if (!items || !items.length) {
    const li = el('li');
    li.appendChild(el('span', 'muted', 'Noch nicht genug Daten'));
    list.appendChild(li);
    return;
  }
  for (const item of items) {
    const li = el('li');
    li.append(el('span', '', item.name), el('span', 'dish-count', countFn(item)));
    list.appendChild(li);
  }
}

function renderLastSync(last) {
  if (!last) {
    lastSyncEl.textContent = 'noch nie synchronisiert';
    return;
  }
  const when = new Date(last.finished_at || last.started_at).toLocaleString('de-DE');
  lastSyncEl.textContent = last.ok ? `letzter Sync: ${when}` : `letzter Sync fehlgeschlagen (${when})`;
}

// --- Sync ---
const syncBtn = document.getElementById('syncBtn');
syncBtn.addEventListener('click', async () => {
  syncBtn.disabled = true;
  syncBtn.classList.add('spinning');
  syncBtn.textContent = '🔄 Synchronisiere...';
  try {
    await api('/sync', 'POST');
  } catch (err) {
    toast('⚠️ Sync-Fehler: ' + err.message);
  } finally {
    syncBtn.disabled = false;
    syncBtn.classList.remove('spinning');
    syncBtn.textContent = '🔄 Jetzt synchronisieren';
    await Promise.all([loadWeek(), loadStats(), loadOpen()]);
  }
});

// --- Sync-Zeitplan ---
document.getElementById('scheduleSaveBtn').addEventListener('click', async () => {
  const weekday = Number(document.getElementById('scheduleWeekday').value);
  const [hour, minute] = document.getElementById('scheduleTime').value.split(':').map(Number);
  const statusEl = document.getElementById('scheduleStatus');
  try {
    const res = await fetch('/api/settings/sync-schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weekday, hour, minute }),
    });
    const result = await res.json();
    statusEl.textContent = result.ok ? 'Zeitplan gespeichert.' : 'Fehler: ' + result.message;
  } catch (err) {
    statusEl.textContent = 'Fehler: ' + err.message;
  }
});

// Die App bleibt auf dem Handy oft tagelang offen - beim Zurückkehren auffrischen.
let shownDay = toISO(todayLocal());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const today = toISO(todayLocal());
  if (today !== shownDay) {
    shownDay = today;
    postponed = new Set();
    currentMonday = getMonday(todayLocal());
    loadWeek();
  }
  loadOpen();
});

loadParent();
loadOpen();
loadWeek();
