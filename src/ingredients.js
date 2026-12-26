'use strict';

/**
 * Exakt gleiche Gerichte kommen selten wieder, ähnliche ständig. Deshalb wird
 * jedes Gericht groben Zutaten-Gruppen zugeordnet, über die sich Vorlieben auch
 * auf noch nie gegessene Gerichte übertragen lassen.
 */
const GROUPS = [
  { key: 'nudeln', label: 'Nudeln', emoji: '🍝', re: /nudel|pasta|carbonara|fusilli|farfalle|penne|spaghetti|makkaroni|tortellini|ravioli|lasagne|rigatoni|gnocchi|maultasche/ },
  { key: 'spaetzle', label: 'Spätzle', emoji: '🧀', re: /spätzle/ },
  { key: 'reis', label: 'Reis', emoji: '🍚', re: /reis(?!e)|risotto|paella/ },
  { key: 'kartoffeln', label: 'Kartoffeln', emoji: '🥔', re: /(?<!süß)kartoffel|pommes|kroketten|rösti|reibekuchen/ },
  { key: 'knoedel', label: 'Knödel', emoji: '🥟', re: /knödel|klöße|kloß/ },
  { key: 'suess', label: 'Süßes', emoji: '🥞', re: /pfannkuchen|milchreis|grießbrei|kaiserschmarrn|dampfnudel|germknödel|waffel/ },
  { key: 'fisch', label: 'Fisch', emoji: '🐟', re: /fisch|seelachs|lachs|kabeljau/ },
  { key: 'gefluegel', label: 'Geflügel', emoji: '🍗', re: /geflügel|hähnchen|hühner|huhn|pute|chicken/ },
  { key: 'rind', label: 'Rind', emoji: '🐄', re: /rind/ },
  { key: 'schnitzel', label: 'Schnitzel & Paniertes', emoji: '🥪', re: /schnitzel|nugget|paniert|cordon|backfisch/ },
  { key: 'hack', label: 'Frikadelle & Bolognese', emoji: '🧆', re: /frikadelle|bolognese|hackfleisch|hackbällchen|köttbullar|cevapcici|burger/ },
  { key: 'eintopf', label: 'Suppe & Eintopf', emoji: '🍲', re: /suppe|eintopf|chili/ },
  { key: 'huelsen', label: 'Bohnen & Linsen', emoji: '🫘', re: /bohne|linse|kichererbse|falafel|chili/ },
  { key: 'kaese', label: 'Käse', emoji: '🧀', re: /käse|cheese|mozzarella|feta/ },
  { key: 'tomate', label: 'Tomatensoße', emoji: '🍅', re: /tomate|bolognese|napoli/ },
  { key: 'gemuese', label: 'Gemüsegerichte', emoji: '🥦', re: /gemüse|brokkoli|spinat|zucchini|ratatouille|kohlrabi|blumenkohl|lauch/ },
];

/**
 * Trennt das Hauptgericht von "Salat vom Buffet" und Nachtisch, die an fast
 * jedem Gericht hängen und Namen lang und Vergleiche ungenau machen.
 */
function splitDish(name) {
  const text = String(name || '').replace(/\s+/g, ' ').trim();
  const salad = text.match(/^(.*?),?\s*Salat vo[nm] Buffet\s*(?:[-–]\s*(.*))?$/i);
  if (salad) return { main: salad[1].trim() || text, side: ['Salat', salad[2]].filter(Boolean).join(' · ') };
  const dessert = text.match(/^(.*?)\s+[-–]\s+([^-–]+)$/);
  if (dessert) return { main: dessert[1].trim(), side: dessert[2].trim() };
  return { main: text, side: '' };
}

/** Kurzform für Benachrichtigungen: nur bis zur ersten Beilage. */
function shortDish(name) {
  const main = splitDish(name).main.replace(/\s*«[^»]*»/g, '');
  const short = main.split(/\s+(?:mit|an|dazu|in|auf|aus)\s+|,/)[0].trim();
  return short.length >= 4 ? short : main;
}

function groupsOf(name) {
  const main = splitDish(name).main.toLowerCase();
  return GROUPS.filter((g) => g.re.test(main));
}

module.exports = { GROUPS, splitDish, shortDish, groupsOf };
