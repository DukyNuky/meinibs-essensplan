# Essensplan in Home Assistant

Der Essensplan entscheidet und liefert fertige Texte, Home Assistant verschickt nur.
So braucht der Essensplan keinen Zugang zu Home Assistant.

| Automation | Wann | An wen |
| --- | --- | --- |
| Nach dem Essen fragen | 20 min nach Schulschluss, nochmal 19:00, wenn noch offen | Matheos Handy, mit 👍 😐 👎 |
| Bewertung speichern | Tipp auf einen Knopf | – |
| Essen bestellen | 17:30, Mo–Do für morgen, sonntags für die Woche | Eltern per Telegram |
| Krank gemeldet | 6–8 Uhr, wenn WebUntis eine Abwesenheit über Mittag zeigt | Eltern per Telegram |
| Essen abbestellen | Knopf in der Krank-Nachricht oder abendlichen Erinnerung | Storno an beide Eltern, sonstige Antworten an den, der gedrückt hat |
| Guthaben knapp | Unterschreiten der Grenze aus "Für Eltern" | Eltern per Telegram |

## Dateien

- `custom_components/untis_abwesenheit/` → `/config/custom_components/`. Liest die
  Abwesenheiten mit den Zugangsdaten der WebUntis-Integration, aber eigener Sitzung.
  Grund und Bemerkung werden nicht übernommen.
- `configuration-zusatz.yaml` → `rest_command`-Teil unter das vorhandene
  `rest_command:`, der Rest ans Ende der `configuration.yaml`. Danach neu starten.
- `automationen.json`, `skripte.json` → über `/api/config/automation/config/<id>`
  bzw. `/api/config/script/config/<id>`.
- `karten-mein-tag.json` → erste Sektion der Ansicht "Mein Tag".

## Krankmeldung

Essen muss bis 8 Uhr am selben Tag abbestellt sein. Abgefragt wird deshalb nur von
6 bis 8 Uhr, alle 5 Minuten (und einmal beim Start). Der Hinweis kommt
je Fehltag einmal; ist das Essen am Vorabend noch immer bestellt, erinnert die
Bestell-Automation um 17:30 erneut. Verspätungen ohne Mittagszeit (12:00–13:30)
lösen nichts aus.

Von allein wird nie abbestellt, nur per Knopf in Telegram oder unter "Für Eltern". Der
Essensplan nimmt dafür nur anstehende Fehltage an und fragt danach bei meinibs nach, ob
das Essen wirklich weg ist.
