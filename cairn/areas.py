"""The mode's areas.local.json: species types, map regions and the "what lives here" counts.

Local-only game data, never committed. Without the file the map groups species by checklist
and offers only the circle-free totals.
"""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Callable, Iterable
from typing import Any

from .packs import Mode, _in_polygon, _is_num, _is_pos

log = logging.getLogger(__name__)

FILE = "areas.local.json"

Inside = Callable[[float, float], bool]


def _name(value: Any) -> str | dict[str, str] | None:
    if isinstance(value, str) and value:
        return value
    if isinstance(value, dict):
        return {k: v for k, v in value.items() if isinstance(v, str) and v} or None
    return None


def _polygons(raw: Any) -> list[list[list[float]]]:
    return [
        p for p in raw if isinstance(p, list) and len(p) >= 3 and all(_is_pos(v) for v in p)
    ] if isinstance(raw, list) else []


def load(mode: Mode) -> dict[str, Any]:
    """Types (in order), regions (with their spoiler level) and the circle's radius limits."""
    out: dict[str, Any] = {"types": [], "regions": [], "circle": None}
    path = mode.path / FILE
    if not path.is_file():
        return out
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return out
    if not isinstance(data, dict):
        log.warning("%s: must be an object; ignored", path)
        return out
    for raw in data.get("types") or []:
        if not (isinstance(raw, dict) and isinstance(raw.get("id"), str) and _name(raw.get("name"))):
            continue
        order = raw.get("order")
        out["types"].append({
            "id": raw["id"], "name": _name(raw["name"]), "on": raw.get("on") is True,
            "order": order if _is_num(order) else 0,
            "entries": [e for e in raw.get("entries") or [] if isinstance(e, str)],
        })
    out["types"].sort(key=lambda t: t["order"])
    for raw in data.get("regions") or []:
        if not (isinstance(raw, dict) and isinstance(raw.get("id"), str) and _name(raw.get("name"))):
            continue
        if polygons := _polygons(raw.get("polygons")):
            out["regions"].append({
                "id": raw["id"], "name": _name(raw["name"]), "polygons": polygons,
                "spoiler": _spoiler(mode, polygons),
            })
    circle = data.get("circle")
    if isinstance(circle, dict) and all(_is_num(circle.get(k)) for k in ("min", "max", "default")):
        if 0 < circle["min"] <= circle["default"] <= circle["max"]:
            out["circle"] = {k: circle[k] for k in ("min", "max", "default")}
    return out


def _spoiler(mode: Mode, polygons: list[list[list[float]]]) -> str | None:
    """The level a region is hidden behind: the one most of its outline falls in."""
    vertices = [v for polygon in polygons for v in polygon]
    levels = [mode.spoiler_at(mode.default_map, lat, lng) for lat, lng in vertices]
    closed = [level for level in levels if level is not None]
    if len(closed) * 2 <= len(vertices):
        return None
    return max(set(closed), key=closed.count)


def in_region(region: dict[str, Any]) -> Inside:
    boxes = [
        (min(v[0] for v in p), max(v[0] for v in p), min(v[1] for v in p), max(v[1] for v in p), p)
        for p in region["polygons"]
    ]
    return lambda lat, lng: any(
        a <= lat <= b and c <= lng <= d and _in_polygon(lat, lng, p) for a, b, c, d, p in boxes
    )


def in_circle(lat: float, lng: float, radius: float) -> Inside:
    return lambda a, b: math.hypot(a - lat, b - lng) <= radius


def in_box(south: float, west: float, north: float, east: float) -> Inside:
    return lambda lat, lng: south <= lat <= north and west <= lng <= east


def count(
    entries: Iterable[tuple[str, list[list[float]]]], inside: Inside | None, hidden: list[list[list[float]]]
) -> dict[str, int]:
    """{entry: points inside the area and outside the hidden regions}, leaving out zeros."""
    out: dict[str, int] = {}
    for key, points in entries:
        n = sum(
            1
            for p in points
            if (inside is None or inside(p[0], p[1]))
            and not any(_in_polygon(p[0], p[1], polygon) for polygon in hidden)
        )
        if n:
            out[key] = n
    return out
