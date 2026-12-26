"""Reine Datenumwandlung, ohne Home Assistant testbar."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

# Bis 8 Uhr muss das Essen abbestellt sein, danach lohnt die Abfrage nicht mehr.
POLL_FROM_HOUR = 6
POLL_UNTIL_HOUR = 8
POLL_EVERY = timedelta(minutes=5)


def next_poll(now: datetime) -> timedelta:
    """Zeit bis zur nächsten Abfrage: alle 5 min von 6 bis 8, sonst bis 6 Uhr."""
    start = now.replace(hour=POLL_FROM_HOUR, minute=0, second=0, microsecond=0)
    end = now.replace(hour=POLL_UNTIL_HOUR, minute=0, second=0, microsecond=0)
    if start <= now and now + POLL_EVERY < end:
        return POLL_EVERY
    if now >= start:
        start += timedelta(days=1)
    return max(start - now, timedelta(seconds=5))


def _date(value: Any) -> str | None:
    """20270113 -> 2027-01-13"""
    text = str(value or "")
    if len(text) != 8 or not text.isdigit():
        return None
    return f"{text[:4]}-{text[4:6]}-{text[6:]}"


def _time(value: Any, fallback: str) -> str:
    """800 -> 08:00"""
    if value is None or not str(value).isdigit():
        return fallback
    text = str(value).zfill(4)
    return f"{text[:2]}:{text[2:]}"


def parse_absences(response: Any) -> list[dict[str, str]]:
    """Wandelt die WebUntis-Antwort um. Bewusst ohne Grund und Bemerkung."""
    data = response.get("data") if isinstance(response, dict) else None
    items = data.get("absences") if isinstance(data, dict) else None
    if not isinstance(items, list):
        # Fehlerantworten dürfen nie wie "keine Abwesenheit" aussehen.
        raise ValueError("WebUntis hat keine Abwesenheitsliste geliefert")
    result = []
    for item in items:
        start = _date(item.get("startDate"))
        end = _date(item.get("endDate"))
        if not start or not end:
            continue
        result.append(
            {
                "start_date": start,
                "end_date": end,
                "start_time": _time(item.get("startTime"), "00:00"),
                "end_time": _time(item.get("endTime"), "23:59"),
            }
        )
    return sorted(result, key=lambda a: (a["start_date"], a["start_time"]))
