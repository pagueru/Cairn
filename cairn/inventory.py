"""The inventory read from the last imported save, named and grouped for the Inventory tab.

Item names, places and groups come from the mode's local-only inventory.local.json; without
that file there is no tab. Nothing here counts as progress or goes into a backup.
"""

from __future__ import annotations

import json
import logging
from typing import Any

log = logging.getLogger(__name__)

FILE = "inventory.local.json"
SETTING = "save_inventory"  # not a backup setting: the next import brings it back


def _text(value: Any) -> str | dict[str, str] | None:
    """A plain string, or {language: string} for the page to pick from."""
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, dict):
        out = {k: v.strip() for k, v in value.items() if isinstance(v, str) and v.strip()}
        return out or None
    return None


def _details(item: dict) -> dict[str, Any]:
    """An item's optional extras for its window: about, value, note, uses and where."""
    out: dict[str, Any] = {f: text for f in ("about", "value", "note") if (text := _text(item.get(f)))}
    uses = []
    for use in item.get("uses") if isinstance(item.get("uses"), list) else []:
        name = _text(use.get("name")) if isinstance(use, dict) else None
        if name is None:
            continue
        qty = use.get("qty")
        row = {"name": name, "qty": qty if type(qty) is int and qty > 0 else 1, "by": _text(use.get("by"))}
        row |= {f: text for f in ("set", "entry") if (text := _text(use.get(f)))}
        uses.append(row)
    if uses:
        out["uses"] = uses
    where = item.get("where")
    if isinstance(where, dict) and all(isinstance(where.get(f), str) for f in ("checklist", "item")):
        out["where"] = {"checklist": where["checklist"], "item": where["item"]}
    if item.get("money") is True:  # the quantity is in cents
        out["money"] = True
    return out


def _table(data: dict, field: str) -> dict[str, dict]:
    raw = data.get(field)
    return {k.lower(): v for k, v in raw.items() if isinstance(v, dict)} if isinstance(raw, dict) else {}


def load(mode) -> dict[str, Any] | None:
    """The mode's inventory.local.json; None when it is missing or broken."""
    path = mode.path / FILE
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return None
    if not isinstance(data, dict):
        log.warning("%s: must be an object; ignored", path)
        return None
    groups = [g for g in data.get("groups") or [] if isinstance(g, dict) and isinstance(g.get("id"), str)]
    return {"groups": groups, "places": _table(data, "places"), "items": _table(data, "items")}


def view(local: dict[str, Any], stored: str | None, icons: dict[str, str]) -> dict[str, Any]:
    """What the page shows: rows by group in the file's order, the count of unnamed items and,
    for the item guide, how many of each item each place holds.

    An item's own group wins over its place's only when marked "pinned" (documents carried in
    the bag); otherwise the place's group, then the item's, then the last group.
    """
    places = local["places"]
    out: dict[str, Any] = {
        "imported": False, "saved_at": None, "groups": [], "unknown": 0, "holdings": {},
        "places": {p["id"]: _text(p.get("label")) or p["id"] for p in places.values() if isinstance(p.get("id"), str)},
    }
    try:
        data = json.loads(stored) if stored else None
        rows = [(f"{int(i):08x}", f"{int(p):08x}", int(n)) for i, p, n in data["rows"]] if data else None
    except (ValueError, TypeError, KeyError, RecursionError):
        rows = None
    if rows is None:
        return out
    out["imported"], out["saved_at"] = True, data.get("saved_at")
    order = [g["id"] for g in local["groups"]]
    found: dict[str, dict[tuple, dict]] = {}
    unknown: set[str] = set()
    for item_hash, place_hash, qty in rows:
        item = local["items"].get(item_hash) or {}
        if item.get("empty") is True:  # the game's "None" placeholder for a free slot
            continue
        place = places.get(place_hash) or {}
        held = out["holdings"].setdefault(item_hash, {})
        place_id = place.get("id") if isinstance(place.get("id"), str) else "elsewhere"
        held[place_id] = held.get(place_id, 0) + qty
        name = _text(item.get("name"))
        if name is None:
            unknown.add(item_hash)
            continue
        first, second = (item, place) if item.get("pinned") else (place, item)
        group = first.get("group") or second.get("group")
        if group not in order:
            group = order[-1] if order else None
        icon = icons.get(item.get("icon")) if isinstance(item.get("icon"), str) else None
        # One row for same-named variants; the page's language decides, not the English name.
        shown = name.get("pt-BR", name) if isinstance(name, dict) else name
        key = (json.dumps(shown, sort_keys=True), icon)
        row = found.setdefault(group, {}).setdefault(
            key, {"id": item_hash, "name": name, "qty": 0, "icon": icon, **_details(item)})
        row["qty"] += qty
        if item_hash != row["id"] and item_hash not in row.get("also", []):
            row.setdefault("also", []).append(item_hash)
    out["groups"] = [
        {"id": g["id"], "name": _text(g.get("name")) or g["id"], "rows": list(found[g["id"]].values())}
        for g in local["groups"] if g["id"] in found
    ]
    out["unknown"] = len(unknown)
    return out
