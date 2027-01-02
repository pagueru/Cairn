"""The mode's camp.local.json: what the camp's ledger sells and the mission that opens it.

Local-only game data, never committed; without the file the page shows nothing of it.

{"name": name, "mission": "<checklist>/<item>", "until": ["<checklist>/<item>"],
 "upgrades": [{"id": id, "name": name, "from": level, "steps": [{"price": name, "about": name}]}]}

A name is a string or {language: string}. What was bought comes from the last imported save.
"""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING, Any

from .inventory import _text

if TYPE_CHECKING:
    from .packs import Mode

log = logging.getLogger(__name__)

FILE = "camp.local.json"
SETTING = "save_camp"  # {upgrade id: times bought}, or "" when the last save did not say


def _upgrade(raw: Any) -> dict[str, Any] | None:
    steps = raw.get("steps") if isinstance(raw, dict) else None
    if not isinstance(steps, list) or not steps or not isinstance(raw.get("id"), str):
        return None
    rows = [
        {"price": _text(step.get("price")), "about": _text(step.get("about"))}
        for step in steps
        if isinstance(step, dict)
    ]
    name = _text(raw.get("name"))
    if not name or len(rows) != len(steps) or not all(r["price"] and r["about"] for r in rows):
        return None
    out = {"id": raw["id"], "name": name, "steps": rows}
    if "from" in raw:  # as in places.py: unknown stays closed
        out["from"] = raw["from"] if isinstance(raw["from"], str) else ""
    return out


def load(mode: Mode) -> dict[str, Any] | None:
    """The file, or None unless all of it is usable: a part could show a wrong level."""
    path = mode.path / FILE
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        until, mission = data["until"], data["mission"]
        out = {
            "name": _text(data["name"]),
            "mission": mission,
            "until": until,
            "upgrades": [_upgrade(raw) for raw in data["upgrades"]],
        }
        refs = isinstance(until, list) and all(isinstance(ref, str) for ref in [mission, *until])
    except (OSError, ValueError, RecursionError, KeyError, TypeError) as e:
        log.warning("%s: %r; ignored", path, e)
        return None
    if not refs or not out["name"] or not out["upgrades"] or None in out["upgrades"]:
        log.warning("%s: a part of it is not usable; ignored", path)
        return None
    return out


def view(local: dict[str, Any], stored: str | None, done: set[str]) -> list[dict[str, Any]] | None:
    """Each upgrade with how often it was bought and the next step.

    None while the ledger is closed, once a mission in `until` is done, and when the save and the
    file do not match.
    """
    try:
        bought = json.loads(stored) if stored else None
    except ValueError:
        bought = None
    if not isinstance(bought, dict) or any(f"check:{ref}" in done for ref in local["until"]):
        return None
    rows = []
    for upgrade in local["upgrades"]:
        steps, count = upgrade["steps"], bought.get(upgrade["id"])
        if type(count) is not int or not 0 <= count <= len(steps):
            return None
        row = {"name": upgrade["name"], "bought": count, "steps": len(steps)}
        row["next"] = steps[count] if count < len(steps) else None
        rows.append(row | {k: v for k, v in upgrade.items() if k == "from"})
    if f"check:{local['mission']}" not in done and not any(row["bought"] for row in rows):
        return None
    return rows
