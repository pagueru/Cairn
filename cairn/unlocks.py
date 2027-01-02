"""The mode's unlocks.local.json: what each mission unlocks and the ability missions raise.

Local-only game data, never committed; without the file the page shows neither.

{"missions": {"<checklist>/<item>": {"sold": [name], "given": [name], "limited": bool,
                                "from": level}},
 "ability": {"name": name, "levels": [{"about": name, "mission": "<checklist>/<item>"}]},
 "guide_levels": {"<checklist>/<item>": {field: [[mark, level or null]]}}}

A name is a string or {language: string}; the latter may carry "item": [item code], which goes
out as "codes": {"sold": [code], "given": [code]} so that an item's sheet can name the mission,
and "ref": ["<checklist>/<item>"] for an entry without a code, sent the same way as "refs". The player's level comes from the last imported save.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import TYPE_CHECKING, Any

from .inventory import _text

if TYPE_CHECKING:
    from .packs import Mode

log = logging.getLogger(__name__)

FILE = "unlocks.local.json"
SETTING = "save_ability"  # {"level": n}, or "" when the last save did not say
CODE = re.compile(r"0x([0-9a-fA-F]{1,8})")
# The guide texts that can tell the story ahead. A list is levelled line by line, a string
# sentence by sentence.
GUIDE_TEXTS = ("unlock", "places", "how", "available", "missable")
SENTENCE = re.compile(r"""(?<=[.!?])\s+(?=["'A-ZÀ-Ý])""")


def _codes(rows: list) -> list[str]:
    """The item codes beside the usable names, as the bag spells them (8 hex digits)."""
    out: dict[str, None] = {}
    for row in rows:
        items = row.get("item") if isinstance(row, dict) and _text(row) else None
        for code in items if isinstance(items, list) else []:
            if isinstance(code, str) and (m := CODE.fullmatch(code)):
                out[m[1].lower().zfill(8)] = None
    return list(out)


def _refs(rows: list) -> list[str]:
    """The entries named beside the usable names."""
    out: dict[str, None] = {}
    for row in rows:
        refs = row.get("ref") if isinstance(row, dict) and _text(row) else None
        out.update(dict.fromkeys(r for r in refs if isinstance(r, str)) if isinstance(refs, list) else {})
    return list(out)


def _missions(raw: Any) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for ref, groups in raw.items() if isinstance(raw, dict) else ():
        if not isinstance(groups, dict):
            continue
        entry: dict[str, Any] = {}
        for group in ("sold", "given"):
            rows = groups.get(group) if isinstance(groups.get(group), list) else []
            if names := [n for n in map(_text, rows) if n]:
                entry[group] = names
            if codes := _codes(rows):
                entry.setdefault("codes", {})[group] = codes
            if refs := _refs(rows):
                entry.setdefault("refs", {})[group] = refs
        if "sold" in entry and groups.get("limited") is True:
            entry["limited"] = True
        if entry:
            if "from" in groups:  # as in places.py: unknown stays closed
                entry["from"] = groups["from"] if isinstance(groups["from"], str) else ""
            out[ref] = entry
    return out


def _ability(raw: Any) -> dict[str, Any] | None:
    """None unless every level is usable: a gap would give the wrong one."""
    levels = raw.get("levels") if isinstance(raw, dict) else None
    if not isinstance(levels, list) or not levels or not (name := _text(raw.get("name"))):
        return None
    rows = []
    for raw_level in levels:
        about = _text(raw_level.get("about")) if isinstance(raw_level, dict) else None
        if about is None or not isinstance(raw_level.get("mission"), str):
            return None
        rows.append({"about": about, "mission": raw_level["mission"]})
    return {"name": name, "levels": rows}


def load(mode: Mode) -> dict[str, Any]:
    """The file's usable parts."""
    path = mode.path / FILE
    data: Any = {}
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError, RecursionError) as e:
            log.warning("%s: %s; ignored", path, e)
    if not isinstance(data, dict):
        log.warning("%s: must be an object; ignored", path)
        data = {}
    levels = data.get("guide_levels")
    return {
        "ability": _ability(data.get("ability")),
        "missions": _missions(data.get("missions")),
        "guide_levels": levels if isinstance(levels, dict) else None,
    }


def mark(text: str) -> str:
    """Ties a level to the sentence it was worked out from."""
    return hashlib.sha1(text.encode(), usedforsecurity=False).hexdigest()[:10]


def gate(entry: dict[str, Any], levels: Any, last: str) -> dict[str, Any]:
    """The guide entry plus {"gated": {field: [[sentence, level]]}} for the fields that wait.

    A sentence whose mark is not in the table was never levelled, so it waits for the last level.
    """
    gated = {}
    for field in GUIDE_TEXTS:
        if not (value := entry.get(field)):
            continue
        units = value if isinstance(value, list) else SENTENCE.split(value)
        rows = levels.get(field) if isinstance(levels, dict) else None
        out = []
        for i, unit in enumerate(units):
            row = rows[i] if isinstance(rows, list) and i < len(rows) else None
            known = isinstance(row, list) and len(row) == 2 and row[0] == mark(unit)
            level = row[1] if known else last
            out.append([unit, level if level is None or isinstance(level, str) else last])
        if any(level is not None for _, level in out):
            gated[field] = out
    return {**entry, "gated": gated} if gated else entry


def _level_from_marks(levels: list[dict], done: set[str], sources: dict[str, str]) -> int | None:
    """For a save imported before the level was kept: the missions that save ticked.

    None when one was ticked another way (it may not be in the save) or the run has a gap.
    """
    keys = [f"check:{level['mission']}" for level in levels]
    ticked = [k in done for k in keys]
    if any(k in done and sources.get(k) != "save" for k in keys):
        return None
    level = sum(ticked)
    return level if all(ticked[:level]) else None


def view(
    local: dict[str, Any],
    stored: str | None,
    done: set[str],
    sources: dict[str, str],
) -> dict[str, Any]:
    """What the page shows. Only the current level's text and the next one's mission go out."""
    out: dict[str, Any] = {"ability": None, "missions": local["missions"]}
    if not (ability := local["ability"]):
        return out
    levels = ability["levels"]
    if stored is None:
        level = _level_from_marks(levels, done, sources)
    else:
        try:
            level = json.loads(stored)["level"] if stored else None
        except (ValueError, TypeError, KeyError):
            level = None
    if type(level) is int and 1 <= level <= len(levels):
        out["ability"] = {
            "name": ability["name"],
            "level": level,
            "about": levels[level - 1]["about"],
            "next": levels[level]["mission"] if level < len(levels) else None,
        }
    return out
