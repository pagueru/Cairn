"""Pack translations: a mode's text in other languages, falling back to English.

A mode can carry an i18n/ folder next to mode.yaml:

    <lang>.json         shipped with the pack
    <lang>.local.json   only on this server's data volume; wins field by field

Keys are pack keys (marker:..., check:..., category:..., checklist:..., section:...,
group:..., spoiler:...) plus "mode", "spoilers" and "variant". See docs/pack-format.md.
"""

from __future__ import annotations

import json
import logging
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pathlib import Path

    from .packs import Mode

log = logging.getLogger("cairn")

FIELDS = ("name", "notes", "description", "label")

# Tags the browser's Intl functions accept: language, optional four-letter script,
# optional region of two letters or three digits (pt-BR, es, zh-Hant, es-419).
LANGUAGE_TAG = re.compile(r"^[A-Za-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|[0-9]{3}))?$")


def languages(mode_dir: Path) -> list[str]:
    """Languages with a public or local translation file for this mode, sorted.

    File names must be valid language tags; anything else is ignored with a warning.
    """
    folder = mode_dir / "i18n"
    if not folder.is_dir():
        return []
    found = set()
    for path in folder.iterdir():
        if not path.is_file() or not path.name.endswith(".json"):
            continue
        lang = path.name.removesuffix(".json").removesuffix(".local")
        if not LANGUAGE_TAG.fullmatch(lang):
            log.warning("%s: not a valid language tag; ignored", path)
            continue
        found.add(lang)
    return sorted(found)


def _utf8_ok(text: str) -> bool:
    """False for text JSON can carry but UTF-8 cannot, such as lone surrogates."""
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _read_file(path: Path) -> dict[str, dict[str, str]]:
    """One translation file as {key: {field: text}}; a broken file is logged and counts as empty."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: translation ignored: %s", path, e)
        return {}
    if not isinstance(raw, dict):
        log.warning("%s: translation must be a JSON object; ignored", path)
        return {}
    out: dict[str, dict[str, str]] = {}
    for key, entry in raw.items():
        if not isinstance(entry, dict) or not _utf8_ok(key):
            continue
        fields = {
            field: value
            for field, value in entry.items()
            if field in FIELDS and isinstance(value, str) and value.strip() and _utf8_ok(value)
        }
        if fields:
            out[key] = fields
    return out


def catalogue(mode_dir: Path, lang: str) -> dict[str, dict[str, str]]:
    """One language's translation: the local file over the public one, field by field."""
    folder = mode_dir / "i18n"
    out: dict[str, dict[str, str]] = {}
    for name in (f"{lang}.json", f"{lang}.local.json"):
        path = folder / name
        if not path.is_file():
            continue
        for key, fields in _read_file(path).items():
            out.setdefault(key, {}).update(fields)
    return out


def _add(out: dict[str, set[str]], key: str, **values: object) -> None:
    fields = {name for name, value in values.items() if isinstance(value, str) and value.strip()}
    if fields:
        out.setdefault(key, set()).update(fields)


def known_fields(mode: Mode) -> dict[str, set[str]]:
    """Every key a mode accepts, with the fields that have English text."""
    out: dict[str, set[str]] = {}
    _add(out, "mode", name=mode.name)
    for source in mode.game.sources:
        _add(out, f"source:{source.get('url')}", name=source.get("name"))
    if mode.variant:
        _add(out, "variant", label=mode.variant.get("label"))
    if mode.spoilers:
        _add(out, "spoilers", label=mode.spoilers.get("label"))
        for level in mode.spoilers.get("levels", []):
            _add(out, f"spoiler:{level['id']}", name=level.get("name"))
    for cat in mode.categories.values():
        _add(out, f"category:{cat.id}", name=cat.name, description=cat.description)
        _add(out, f"group:{cat.group}", name=cat.group)
    for checklist in mode.checklists.values():
        _add(out, f"checklist:{checklist.id}", name=checklist.name)
        _add(out, f"group:{checklist.group}", name=checklist.group)
        for section in checklist.sections:
            _add(out, f"section:{checklist.id}/{section.id}", name=section.name)
            for item in section.items:
                _add(out, item.key, name=item.name, notes=item.notes)
    for marker in mode.markers.values():
        _add(out, marker.key, name=marker.name, notes=marker.notes)
    return out
