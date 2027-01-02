"""The mode's places.local.json: where an entry is on the map and who gives a mission.

A place is a mission's start or a piece to pick up. A mission that starts by itself has no
place: `after` names what it follows.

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
NEW_GAME = "new-game"  # `after` of the mission the game opens with


def _missions(mode: Mode) -> dict[str, str]:
    """What `after` may say, to the entry it means: "<list>/<item>" or the save's mission id."""
    found: dict[str, str] = {}
    for checklist in mode.checklists.values():
        for section in checklist.sections:
            for item in section.items:
                ref = f"{checklist.id}/{item.id}"
                found[ref] = ref
                if item.save and item.save.startswith("mission:"):
                    found[item.save.removeprefix("mission:").lower()] = ref
    return found


def load(mode: Mode) -> dict[str, dict[str, Any]]:
    """{ref: {lat, lng, approx, camp, giver, after, from}}, each entry with only what it has.

    `after` is "new-game" or the "<list>/<item>" of the mission this one starts right after.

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
        if "after" in raw:
            after = raw["after"] if isinstance(raw["after"], str) else ""
            if after != NEW_GAME:
                missions = _missions(mode)
                after = missions.get(after) or missions.get(after.lower())
            if after and after != ref:
                entry["after"] = after
            else:
                log.warning("%s: %s: unknown `after`; ignored", path, ref)
        if entry:
            if "from" in raw:  # an unreadable level stays unknown, which the page keeps closed
                entry["from"] = raw["from"] if isinstance(raw["from"], str) else ""
            out[ref] = entry
    return out
