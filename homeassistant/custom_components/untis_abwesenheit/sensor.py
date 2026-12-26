"""Sensor: Zahl der heutigen und kommenden Abwesenheiten."""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.typing import ConfigType, DiscoveryInfoType
from homeassistant.helpers.update_coordinator import (
    CoordinatorEntity,
    DataUpdateCoordinator,
    UpdateFailed,
)
from homeassistant.util import dt as dt_util

from .absences import next_poll, parse_absences

_LOGGER = logging.getLogger(__name__)

ENDPOINT = "/WebUntis/api/classreg/absences/students"
DAYS_BACK = 40
DAYS_AHEAD = 30


class AbsenceCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Holt die Abwesenheiten beim Start und dann nur morgens vor der Abbestellfrist."""

    def __init__(self, hass: HomeAssistant, student_id: int) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=None,
            name="Untis Abwesenheit",
            update_interval=timedelta(minutes=1),
        )
        self._student_id = student_id

    def _fetch(self, server: Any, start: str, end: str) -> Any:
        session = type(server.session)(
            username=server.username,
            password=server.password,
            server=server.server,
            school=server.school,
            useragent="home-assistant",
        )
        session.login()
        try:
            return session._send_custom_request(  # noqa: SLF001
                ENDPOINT,
                {
                    "startDate": start,
                    "endDate": end,
                    "studentId": self._student_id,
                    "excuseStatusId": -1,
                },
            )
        finally:
            session.logout()

    async def _async_update_data(self) -> dict[str, Any]:
        server = next(
            (s for s in self.hass.data.get("webuntis", {}).values() if hasattr(s, "session")),
            None,
        )
        if server is None:
            self.update_interval = timedelta(minutes=1)
            raise UpdateFailed("WebUntis-Integration ist noch nicht geladen")
        now = dt_util.now()
        start = (now - timedelta(days=DAYS_BACK)).date()
        end = (now + timedelta(days=DAYS_AHEAD)).date()
        self.update_interval = next_poll(now)
        try:
            response = await self.hass.async_add_executor_job(
                self._fetch, server, start.strftime("%Y%m%d"), end.strftime("%Y%m%d")
            )
            absences = parse_absences(response)
        except Exception as err:
            raise UpdateFailed(f"Abruf fehlgeschlagen: {type(err).__name__}: {err}") from err
        return {
            "von": start.isoformat(),
            "bis": end.isoformat(),
            "abwesenheiten": absences,
        }


async def async_setup_platform(
    hass: HomeAssistant,
    config: ConfigType,
    async_add_entities: AddEntitiesCallback,
    discovery_info: DiscoveryInfoType | None = None,
) -> None:
    """Sensor anlegen. Der erste Abruf darf fehlschlagen, er wird wiederholt."""
    if discovery_info is None:
        return
    coordinator = AbsenceCoordinator(hass, discovery_info["student_id"])
    async_add_entities([AbsenceSensor(coordinator)])
    await coordinator.async_refresh()


class AbsenceSensor(CoordinatorEntity[AbsenceCoordinator], SensorEntity):
    """Zustand: Zahl der laufenden und kommenden Abwesenheiten."""

    _attr_name = "Untis Abwesenheiten"
    _attr_unique_id = "untis_abwesenheiten"
    _attr_icon = "mdi:emoticon-sick-outline"

    @property
    def native_value(self) -> int | None:
        if not self.coordinator.data:
            return None
        today = dt_util.now().date().isoformat()
        return sum(a["end_date"] >= today for a in self.coordinator.data["abwesenheiten"])

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return self.coordinator.data or {}
