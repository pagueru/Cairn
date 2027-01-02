"""The mode's places.local.json: where an entry is on the map and who gives a mission.

A place is a mission's start or a piece to pick up.

Local-only game data, never committed. Keyed by "<checklist>/<item>"; without the file the
sheets say nothing about either.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from .packs import Mode, _is_pos

log = logging.getLogger(__name__)

FILE = "places.local.json"


def load(mode: Mode) -> dict[str, dict[str, Any]]:
    """{ref: {lat, lng, approx, camp, giver, from}}, each entry with only what it has.

    `from` is the spoiler level the page waits for before showing the entry, unless it is done.
    """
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
            entry = {
                "lat": raw["lat"],
                "lng": raw["lng"],
                "approx": raw.get("approx") is True,
                "camp": raw.get("camp") is True,
            }
        if isinstance(raw.get("giver"), str) and raw["giver"].strip():
            entry["giver"] = raw["giver"].strip()
        if entry:
            if "from" in raw:  # an unreadable level stays unknown, which the page keeps closed
                entry["from"] = raw["from"] if isinstance(raw["from"], str) else ""
            out[ref] = entry
    return out
