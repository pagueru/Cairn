"""The mode's missions.local.json: where a mission starts and who gives it.

Local-only game data, never committed. Keyed by "<checklist>/<item>"; without the file the
mission sheet says nothing about either.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from .packs import Mode, _is_pos

log = logging.getLogger(__name__)

FILE = "missions.local.json"


def load(mode: Mode) -> dict[str, dict[str, Any]]:
    """{ref: {lat, lng, approx, camp, giver}}, each entry with only what it has."""
    path = mode.path / FILE
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return {}
    if not isinstance(data, dict):
        log.warning("%s: must be an object; ignored", path)
        return {}
    out: dict[str, dict[str, Any]] = {}
    for ref, raw in data.items():
        if not isinstance(raw, dict):
            continue
        entry: dict[str, Any] = {}
        if _is_pos([raw.get("lat"), raw.get("lng")]):
            entry = {"lat": raw["lat"], "lng": raw["lng"],
                     "approx": raw.get("approx") is True, "camp": raw.get("camp") is True}
        if isinstance(raw.get("giver"), str) and raw["giver"].strip():
            entry["giver"] = raw["giver"].strip()
        if entry:
            out[ref] = entry
    return out
