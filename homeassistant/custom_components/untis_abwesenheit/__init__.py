"""Abwesenheiten aus WebUntis als Sensor.

Nutzt die Zugangsdaten der vorhandenen WebUntis-Integration, meldet sich aber
mit einer eigenen Sitzung an, damit sich beide nicht gegenseitig abmelden.
"""

from __future__ import annotations

import voluptuous as vol

from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.discovery import async_load_platform
from homeassistant.helpers.typing import ConfigType

DOMAIN = "untis_abwesenheit"

CONFIG_SCHEMA = vol.Schema(
    {DOMAIN: vol.Schema({vol.Required("student_id"): cv.positive_int})},
    extra=vol.ALLOW_EXTRA,
)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Sensor aus der configuration.yaml einrichten."""
    hass.async_create_task(
        async_load_platform(hass, "sensor", DOMAIN, config[DOMAIN], config)
    )
    return True
