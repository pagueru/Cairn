"""Per-profile progress: which items are done, stored in SQLite.

Progress is a set of done item keys per (profile, game, mode). Item keys
carry a type prefix ("marker:<category>/<id>"), so checklist entries and
other item types can share the table. Percentages are computed from that
set against the pack and never stored, so editing a pack cannot leave stale
totals behind.
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .packs import Mode

log = logging.getLogger("cairn")

SCHEMA_VERSION = 3

SCHEMA = """
CREATE TABLE IF NOT EXISTS done (
    profile  TEXT NOT NULL,
    game     TEXT NOT NULL,
    mode     TEXT NOT NULL,
    item     TEXT NOT NULL,
    done_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (profile, game, mode, item)
);
CREATE TABLE IF NOT EXISTS notes (
    profile  TEXT NOT NULL,
    game     TEXT NOT NULL,
    mode     TEXT NOT NULL,
    item     TEXT NOT NULL,
    text     TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (profile, game, mode, item)
);
CREATE TABLE IF NOT EXISTS settings (
    profile  TEXT NOT NULL,
    game     TEXT NOT NULL,
    mode     TEXT NOT NULL,
    key      TEXT NOT NULL,
    value    TEXT NOT NULL,
    PRIMARY KEY (profile, game, mode, key)
);
"""

# Maps a pre-format-1 pack id to (game id, mode id), or None if unknown.
LegacyResolver = Callable[[str], "tuple[str, str] | None"]


class ProgressStore:
    def __init__(self, db_path: Path | str, resolve_legacy: LegacyResolver | None = None):
        if str(db_path) != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False, timeout=10)
        self._lock = threading.Lock()
        with self._lock, self._conn:
            self._conn.executescript(SCHEMA)
            if self._version() < 1:
                self._migrate_v0(resolve_legacy or (lambda _: None))
                self._conn.execute("PRAGMA user_version = 1")
            if self._version() < 2:
                # Where a done mark came from ("user", "steam"), and items the user
                # unticked, which sync must then leave alone.
                self._conn.execute("ALTER TABLE done ADD COLUMN source TEXT NOT NULL DEFAULT 'user'")
                self._conn.execute(
                    "CREATE TABLE IF NOT EXISTS dismissed (profile TEXT NOT NULL, game TEXT NOT NULL,"
                    " mode TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY (profile, game, mode, item))"
                )
                self._conn.execute("PRAGMA user_version = 2")
            if self._version() < 3:
                # The player's own notes on items: created by SCHEMA above.
                self._conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    def _version(self) -> int:
        return self._conn.execute("PRAGMA user_version").fetchone()[0]

    def _migrate_v0(self, resolve: LegacyResolver) -> None:
        """Version 0 stored found(profile, pack, marker) with marker = '<category>/<id>'.
        Rows whose pack maps to a mode are copied across; the old table is kept
        as found_v0 so nothing is lost."""
        has_old = self._conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'found'"
        ).fetchone()
        if not has_old:
            return
        rows = self._conn.execute("SELECT profile, pack, marker, found_at FROM found").fetchall()
        moved = skipped = 0
        for profile, pack, marker, found_at in rows:
            target = resolve(pack)
            if target is None:
                skipped += 1
                continue
            self._conn.execute(
                "INSERT OR IGNORE INTO done (profile, game, mode, item, done_at) VALUES (?, ?, ?, ?, ?)",
                (profile, target[0], target[1], f"marker:{marker}", found_at),
            )
            moved += 1
        self._conn.execute("ALTER TABLE found RENAME TO found_v0")
        log.warning("Migrated %d progress rows to schema 1 (%d with unknown packs kept in found_v0)", moved, skipped)

    def done(self, profile: str, mode: Mode) -> set[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT item FROM done WHERE profile = ? AND game = ? AND mode = ?",
                (profile, mode.game.id, mode.id),
            ).fetchall()
        return {r[0] for r in rows}

    def set_done(self, profile: str, mode: Mode, item: str, done: bool) -> None:
        """A change made by the player. Unticking also tells sync to leave the
        item alone from now on; ticking it again lifts that."""
        ids = (profile, mode.game.id, mode.id, item)
        with self._lock, self._conn:
            if done:
                self._conn.execute(
                    "INSERT OR IGNORE INTO done (profile, game, mode, item, source) VALUES (?, ?, ?, ?, 'user')", ids
                )
                self._conn.execute(
                    "DELETE FROM dismissed WHERE profile = ? AND game = ? AND mode = ? AND item = ?", ids
                )
            else:
                self._conn.execute(
                    "DELETE FROM done WHERE profile = ? AND game = ? AND mode = ? AND item = ?", ids
                )
                self._conn.execute("INSERT OR IGNORE INTO dismissed VALUES (?, ?, ?, ?)", ids)

    def apply_sync(self, profile: str, mode: Mode, items: set[str], source: str,
                   when: dict[str, str] | None = None) -> list[str]:
        """Mark items done on behalf of a sync source. Never unticks anything and
        skips items the player has unticked. Returns the keys newly marked.

        `when` gives the real time an item was done, where the source knows it
        ("2026-01-31T12:00:00Z": a Steam unlock time, a save's date). New marks
        get it instead of now, and a mark made later than it moves back to it."""
        when = when or {}
        with self._lock, self._conn:
            params = (profile, mode.game.id, mode.id)
            skip = {r[0] for r in self._conn.execute(
                "SELECT item FROM done WHERE profile = ? AND game = ? AND mode = ?"
                " UNION SELECT item FROM dismissed WHERE profile = ? AND game = ? AND mode = ?",
                params + params,
            )}
            added = sorted(items - skip)
            now = self._conn.execute("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now')").fetchone()[0]
            self._conn.executemany(
                "INSERT INTO done (profile, game, mode, item, source, done_at) VALUES (?, ?, ?, ?, ?, ?)",
                [(*params, key, source, min(when.get(key, now), now)) for key in added],
            )
            self._conn.executemany(
                "UPDATE done SET done_at = ? WHERE profile = ? AND game = ? AND mode = ? AND item = ? AND done_at > ?",
                [(at, *params, key, at) for key, at in when.items() if key in items and key not in added],
            )
        return added

    def history(self, profile: str, mode: Mode, limit: int | None = None) -> list[tuple[str, str, str]]:
        """(item, done_at, source) for done items, newest first. Unticking deletes the
        row, so this is when each item still done was marked, not a log of changes."""
        with self._lock:
            return self._conn.execute(
                "SELECT item, done_at, source FROM done WHERE profile = ? AND game = ? AND mode = ?"
                " ORDER BY done_at DESC, item LIMIT ?",
                (profile, mode.game.id, mode.id, -1 if limit is None else limit),
            ).fetchall()

    def notes(self, profile: str, mode: Mode) -> dict[str, str]:
        """The player's own notes, by item key."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT item, text FROM notes WHERE profile = ? AND game = ? AND mode = ?",
                (profile, mode.game.id, mode.id),
            ).fetchall()
        return dict(rows)

    def set_note(self, profile: str, mode: Mode, item: str, text: str) -> None:
        """Saves a note; an empty one deletes it."""
        ids = (profile, mode.game.id, mode.id, item)
        with self._lock, self._conn:
            if text:
                self._conn.execute(
                    "INSERT INTO notes (profile, game, mode, item, text) VALUES (?, ?, ?, ?, ?)"
                    " ON CONFLICT (profile, game, mode, item) DO UPDATE SET text = excluded.text,"
                    " updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
                    (*ids, text),
                )
            else:
                self._conn.execute("DELETE FROM notes WHERE profile = ? AND game = ? AND mode = ? AND item = ?", ids)

    def sources(self, profile: str, mode: Mode) -> dict[str, str]:
        """Done items that were marked by a sync source, with that source."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT item, source FROM done WHERE profile = ? AND game = ? AND mode = ? AND source != 'user'",
                (profile, mode.game.id, mode.id),
            ).fetchall()
        return dict(rows)

    def move_items(self, mode: Mode, moves: dict[str, str]) -> int:
        """Re-key saved progress for items a pack moved ({old key: new key}): done marks,
        unticks, notes and delivered ingredients, for every profile. Where both keys have
        a row the new one stays and the old goes, except delivered counts: the larger of
        each ingredient stays. Returns the number of rows moved."""
        moved = 0
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")  # delivered maps are read, then written
            for table in ("done", "dismissed", "notes"):
                for old, new in moves.items():
                    ids = (mode.game.id, mode.id)
                    moved += self._conn.execute(
                        f"UPDATE OR IGNORE {table} SET item = ? WHERE game = ? AND mode = ? AND item = ?",
                        (new, *ids, old),
                    ).rowcount
                    self._conn.execute(f"DELETE FROM {table} WHERE game = ? AND mode = ? AND item = ?", (*ids, old))
            moved += self._move_delivered(mode, moves)
        return moved

    def _move_delivered(self, mode: Mode, moves: dict[str, str]) -> int:
        """move_items for the delivered maps, inside its transaction: how many maps changed.
        A map that can't be read, or would be over the limits once re-keyed, stays as it is."""
        final = {}
        for old, new in moves.items():  # follow chains to their end; a cycle has none
            seen = {old}
            while new in moves and new not in seen:
                seen.add(new)
                new = moves[new]
            if new not in seen:
                final[old] = new
        changed = 0
        rows = self._conn.execute(
            "SELECT profile, value FROM settings WHERE game = ? AND mode = ? AND key = ?",
            (mode.game.id, mode.id, DELIVERED_KEY),
        ).fetchall()
        for profile, value in rows:
            try:
                data = check_delivered(json.loads(value))
                if not final.keys() & data.keys():
                    continue
                merged: dict[str, dict[str, int]] = {}
                for item_key, marks in data.items():
                    into = merged.setdefault(final.get(item_key, item_key), {})
                    for ingredient_id, count in marks.items():
                        into[ingredient_id] = max(count, into.get(ingredient_id, 0))
                merged = check_delivered(merged)
            except (ValueError, RecursionError):
                continue
            self._conn.execute(
                "UPDATE settings SET value = ? WHERE profile = ? AND game = ? AND mode = ? AND key = ?",
                (delivered_json(merged), profile, mode.game.id, mode.id, DELIVERED_KEY),
            )
            changed += 1
        return changed

    # ---- backup ----

    def export_profile(self, profile: str) -> dict:
        """All of a profile's progress, every game and mode, as plain data (BACKUP_FORMAT)."""
        with self._lock:
            done = self._conn.execute(
                "SELECT game, mode, item, done_at, source FROM done WHERE profile = ? ORDER BY game, mode, done_at, item",
                (profile,),
            ).fetchall()
            dismissed = self._conn.execute(
                "SELECT game, mode, item FROM dismissed WHERE profile = ? ORDER BY game, mode, item", (profile,)
            ).fetchall()
            notes = self._conn.execute(
                "SELECT game, mode, item, text FROM notes WHERE profile = ? ORDER BY game, mode, item", (profile,)
            ).fetchall()
            settings = self._conn.execute(
                "SELECT game, mode, key, value FROM settings WHERE profile = ? AND game != '' AND key IN ("
                + ",".join("?" * len(BACKUP_SETTINGS)) + ") ORDER BY game, mode, key",
                (profile, *BACKUP_SETTINGS),
            ).fetchall()
        return {
            "done": [dict(zip(("game", "mode", "item", "done_at", "source"), r)) for r in done],
            "dismissed": [dict(zip(("game", "mode", "item"), r)) for r in dismissed],
            "settings": [dict(zip(("game", "mode", "key", "value"), r)) for r in settings],
            "notes": [dict(zip(("game", "mode", "item", "text"), r)) for r in notes],
        }

    def restore_profile(self, profile: str, data: dict) -> dict[str, int]:
        """Adds a backup's progress to a profile. Nothing is removed or unticked: entries
        already done keep their date, an untick in the backup only applies to entries
        that aren't done here, and settings here win, except delivered counts: they merge by
        item and ingredient, the larger count staying. Returns how many rows were added or
        raised. `data` must already be checked (check_backup); raises BackupError, changing
        nothing, when the merged deliveries are over the limits."""
        added = {"done": 0, "dismissed": 0, "settings": 0, "notes": 0, "delivered": 0}
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")  # delivered counts are read, then written
            for r in data["done"]:
                cur = self._conn.execute(
                    "INSERT OR IGNORE INTO done (profile, game, mode, item, done_at, source) VALUES (?, ?, ?, ?, ?, ?)",
                    (profile, r["game"], r["mode"], r["item"], r["done_at"], r["source"]),
                )
                added["done"] += cur.rowcount
            for r in data["dismissed"]:
                ids = (profile, r["game"], r["mode"], r["item"])
                if self._conn.execute(
                    "SELECT 1 FROM done WHERE profile = ? AND game = ? AND mode = ? AND item = ?", ids
                ).fetchone():
                    continue
                added["dismissed"] += self._conn.execute("INSERT OR IGNORE INTO dismissed VALUES (?, ?, ?, ?)", ids).rowcount
            for r in data["settings"]:
                if r["key"] == DELIVERED_KEY:
                    raised = self._raise_delivered(profile, r)
                    added["delivered"] += raised
                    added["settings"] += bool(raised)
                    continue
                cur = self._conn.execute(
                    "INSERT OR IGNORE INTO settings (profile, game, mode, key, value) VALUES (?, ?, ?, ?, ?)",
                    (profile, r["game"], r["mode"], r["key"], r["value"]),
                )
                added["settings"] += cur.rowcount
            for r in data["notes"]:
                cur = self._conn.execute(  # a note already here wins
                    "INSERT OR IGNORE INTO notes (profile, game, mode, item, text) VALUES (?, ?, ?, ?, ?)",
                    (profile, r["game"], r["mode"], r["item"], r["text"]),
                )
                added["notes"] += cur.rowcount
        return added

    def _raise_delivered(self, profile: str, row: dict) -> int:
        """Restore's merge of one delivered row, inside its transaction: how many counts rose."""
        where = (profile, row["game"], row["mode"], DELIVERED_KEY)
        stored = self._conn.execute(
            "SELECT value FROM settings WHERE profile = ? AND game = ? AND mode = ? AND key = ?", where
        ).fetchone()
        try:
            data = check_delivered(json.loads(stored[0])) if stored else {}
        except (ValueError, RecursionError):
            data = {}
        raised = 0
        for item_key, marks in json.loads(row["value"]).items():
            for ingredient_id, count in marks.items():
                if count > data.get(item_key, {}).get(ingredient_id, 0):
                    data.setdefault(item_key, {})[ingredient_id] = count
                    raised += 1
        if not raised:
            return 0
        try:
            data = check_delivered(data)
        except DeliveredError as exc:
            raise BackupError(f"with the deliveries already here, {exc}")
        self._conn.execute(
            "INSERT INTO settings (profile, game, mode, key, value) VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT (profile, game, mode, key) DO UPDATE SET value = excluded.value",
            (*where, delivered_json(data)),
        )
        return raised

    def get_profile_setting(self, profile: str, key: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM settings WHERE profile = ? AND game = '' AND mode = '' AND key = ?",
                (profile, key),
            ).fetchone()
        return row[0] if row else None

    def set_profile_setting(self, profile: str, key: str, value: str | None) -> None:
        with self._lock, self._conn:
            if value is None:
                self._conn.execute(
                    "DELETE FROM settings WHERE profile = ? AND game = '' AND mode = '' AND key = ?", (profile, key)
                )
            else:
                self._conn.execute(
                    "INSERT INTO settings (profile, game, mode, key, value) VALUES (?, '', '', ?, ?)"
                    " ON CONFLICT (profile, game, mode, key) DO UPDATE SET value = excluded.value",
                    (profile, key, value),
                )

    def claim_profile(self, src: str, dst: str) -> bool:
        """Give all of src's progress to dst, but only if dst has none yet. Checked
        and moved in one transaction so two concurrent calls can't both move it.
        Returns whether anything moved."""
        tables = ("done", "settings", "dismissed", "notes")
        with self._lock, self._conn:
            def has(profile: str) -> bool:
                return any(self._conn.execute(f"SELECT 1 FROM {t} WHERE profile = ? LIMIT 1", (profile,)).fetchone()
                           for t in tables)
            if has(dst) or not has(src):
                return False
            for table in tables:
                self._conn.execute(f"UPDATE {table} SET profile = ? WHERE profile = ?", (dst, src))
        return True

    def profiles_with(self, key: str) -> dict[str, str]:
        """Every profile that has a given profile setting, e.g. a linked Steam ID."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT profile, value FROM settings WHERE game = '' AND mode = '' AND key = ?", (key,)
            ).fetchall()
        return dict(rows)

    def reset(self, profile: str, mode: Mode) -> None:
        """Clear done items and the spoiler reveal level. The player's notes stay."""
        with self._lock, self._conn:
            for table in ("done", "settings", "dismissed"):  # notes are kept: they aren't progress
                self._conn.execute(
                    f"DELETE FROM {table} WHERE profile = ? AND game = ? AND mode = ?",
                    (profile, mode.game.id, mode.id),
                )

    def get_setting(self, profile: str, mode: Mode, key: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM settings WHERE profile = ? AND game = ? AND mode = ? AND key = ?",
                (profile, mode.game.id, mode.id, key),
            ).fetchone()
        return row[0] if row else None

    def set_setting(self, profile: str, mode: Mode, key: str, value: str) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO settings (profile, game, mode, key, value) VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (profile, game, mode, key) DO UPDATE SET value = excluded.value",
                (profile, mode.game.id, mode.id, key, value),
            )

    def delivered(self, profile: str, mode: Mode) -> dict[str, dict[str, int]]:
        """Delivered ingredient counts of the item guide for this profile and mode."""
        raw = self.get_setting(profile, mode, DELIVERED_KEY)
        if not raw:
            return {}
        try:
            return check_delivered(json.loads(raw))
        except (ValueError, RecursionError):
            return {}

    def set_delivered(self, profile: str, mode: Mode, data: dict[str, dict[str, int]]) -> None:
        """Saves the item guide's delivered ingredient counts; an empty map clears them."""
        if data:
            self.set_setting(profile, mode, DELIVERED_KEY, delivered_json(data))
            return
        with self._lock, self._conn:
            self._conn.execute(
                "DELETE FROM settings WHERE profile = ? AND game = ? AND mode = ? AND key = ?",
                (profile, mode.game.id, mode.id, DELIVERED_KEY),
            )

    def merge_delivered(self, profile: str, mode: Mode, patch: dict[str, dict[str, int]]
                        ) -> dict[str, dict[str, int]]:
        """Writes only the counts in `patch` (zero removes one) over the stored map and
        returns the result. Read and written under one lock, so concurrent writes of other
        counts all survive. Raises DeliveredError when the result is over the limits."""
        with self._lock, self._conn:
            self._conn.execute("BEGIN IMMEDIATE")  # also holds off other processes
            where = (profile, mode.game.id, mode.id, DELIVERED_KEY)
            row = self._conn.execute(
                "SELECT value FROM settings WHERE profile = ? AND game = ? AND mode = ? AND key = ?", where
            ).fetchone()
            try:
                data = check_delivered(json.loads(row[0])) if row else {}
            except (ValueError, RecursionError):
                data = {}
            for item_key, marks in patch.items():
                data[item_key] = {**data.get(item_key, {}), **marks}
            data = check_delivered(data)  # drops the zeros
            if data:
                self._conn.execute(
                    "INSERT INTO settings (profile, game, mode, key, value) VALUES (?, ?, ?, ?, ?)"
                    " ON CONFLICT (profile, game, mode, key) DO UPDATE SET value = excluded.value",
                    (*where, delivered_json(data)),
                )
            else:
                self._conn.execute(
                    "DELETE FROM settings WHERE profile = ? AND game = ? AND mode = ? AND key = ?", where
                )
        return data

    def reveal(self, profile: str, mode: Mode) -> str | None:
        """The furthest spoiler level shown: the saved setting, else the first level."""
        levels = mode.spoiler_ids()
        if not levels:
            return None
        saved = self.get_setting(profile, mode, "reveal")
        return saved if saved in levels else levels[0]

    def reveal_at_least(self, profile: str, mode: Mode, level: str | None) -> None:
        """Raise the reveal level to `level` if it is further on. Completing an item
        means the player has reached its level, so it is no longer a spoiler."""
        levels = mode.spoiler_ids()
        if level is None or level not in levels:
            return
        if levels.index(level) > levels.index(self.reveal(profile, mode)):
            self.set_setting(profile, mode, "reveal", level)


BACKUP_FORMAT = 1
# Mode settings a backup carries: the spoiler reveal level and the item guide's delivered
# ingredients. Sync records ("last import") describe this server's runs and stay behind.
BACKUP_SETTINGS = ("reveal", "delivered")
BACKUP_MAX_ROWS = 200_000
NOTE_MAX = 2000  # characters in one note
_TEXT = re.compile(r"[\x20-\x7e]{1,200}")  # ids and keys: short printable ASCII
_WHEN = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")

# Item guide delivered ingredients, stored as one "delivered" setting value in JSON:
# {item key ("check:<checklist>/<item>"): {ingredient id: count}}.
DELIVERED_KEY = "delivered"
DELIVERED_MAX_ITEMS = 500
DELIVERED_MAX_ROWS = 2000
DELIVERED_MAX_BYTES = 64000
DELIVERED_ID_MAX = 100
DELIVERED_MAX_COUNT = 9999
_ITEM_KEY = re.compile(r"^check:[a-z0-9][a-z0-9_-]*/[a-z0-9][a-z0-9_-]*$")


class DeliveredError(ValueError):
    pass


class BackupError(ValueError):
    pass


def check_delivered(data: object) -> dict[str, dict[str, int]]:
    """Checks a delivered-ingredients map {item key: {ingredient id: count}}.

    Counts are whole numbers from 0 to DELIVERED_MAX_COUNT and zero marks are dropped. The
    map is bounded in items, rows and serialized size. Raises DeliveredError."""
    if not isinstance(data, dict):
        raise DeliveredError("delivered must map item keys to ingredient counts")
    if len(data) > DELIVERED_MAX_ITEMS:
        raise DeliveredError(f"delivered holds at most {DELIVERED_MAX_ITEMS} items")
    out: dict[str, dict[str, int]] = {}
    rows = 0
    for item_key, marks in data.items():
        if not isinstance(item_key, str) or len(item_key) > 200 or not _ITEM_KEY.match(item_key):
            raise DeliveredError(f"delivered item key {item_key!r} must look like check:<checklist>/<item>")
        if not isinstance(marks, dict):
            raise DeliveredError(f"delivered item {item_key!r} must map ingredient ids to counts")
        clean: dict[str, int] = {}
        for ingredient_id, count in marks.items():
            if not isinstance(ingredient_id, str) or not (1 <= len(ingredient_id) <= DELIVERED_ID_MAX):
                raise DeliveredError(f"delivered ingredient ids must be 1 to {DELIVERED_ID_MAX} characters")
            if isinstance(count, bool) or not isinstance(count, int) or not (0 <= count <= DELIVERED_MAX_COUNT):
                raise DeliveredError(f"delivered counts must be whole numbers from 0 to {DELIVERED_MAX_COUNT}")
            if count:
                clean[ingredient_id] = count
        rows += len(clean)
        if rows > DELIVERED_MAX_ROWS:
            raise DeliveredError(f"delivered holds at most {DELIVERED_MAX_ROWS} ingredient counts")
        if clean:
            out[item_key] = clean
    if len(json.dumps(out, separators=(",", ":"), sort_keys=True)) > DELIVERED_MAX_BYTES:
        raise DeliveredError(f"delivered must be at most {DELIVERED_MAX_BYTES} bytes")
    return out


def delivered_json(data: dict[str, dict[str, int]]) -> str:
    """The stored, canonical JSON text of a delivered-ingredients map."""
    return json.dumps(data, separators=(",", ":"), sort_keys=True)


def check_backup(data: object) -> dict:
    """A parsed backup file, checked field by field; raises BackupError saying what's wrong."""
    if not isinstance(data, dict) or data.get("cairn_backup") != BACKUP_FORMAT:
        raise BackupError("not a Cairn backup (or from a newer version of Cairn)")
    out: dict[str, list[dict]] = {}
    fields = {
        "done": ("game", "mode", "item", "done_at", "source"),
        "dismissed": ("game", "mode", "item"),
        "settings": ("game", "mode", "key", "value"),
        "notes": ("game", "mode", "item", "text"),
    }
    for part, names in fields.items():
        rows = data.get(part, [])
        if not isinstance(rows, list) or len(rows) > BACKUP_MAX_ROWS:
            raise BackupError(f"{part!r} must be a list of at most {BACKUP_MAX_ROWS} rows")
        out[part] = []
        for i, row in enumerate(rows):
            if not isinstance(row, dict):
                raise BackupError(f"{part} row {i + 1} is incomplete or has a field that isn't short text")
            if part == "settings":
                key, value = row.get("key"), row.get("value")
                if not all(isinstance(row.get(n), str) and _TEXT.fullmatch(row[n]) for n in ("game", "mode", "key")) \
                        or not isinstance(value, str):
                    raise BackupError(f"settings row {i + 1} is incomplete or has a field that isn't short text")
                if key not in BACKUP_SETTINGS:
                    continue
                if key == DELIVERED_KEY:
                    if len(value) > DELIVERED_MAX_BYTES:
                        raise BackupError(f"settings row {i + 1}: delivered is too large")
                    try:
                        value = delivered_json(check_delivered(json.loads(value)))
                    except (ValueError, RecursionError):
                        raise BackupError(f"settings row {i + 1}: delivered isn't a valid ingredient count map")
                elif not _TEXT.fullmatch(value):
                    raise BackupError(f"settings row {i + 1} is incomplete or has a field that isn't short text")
                out[part].append({**{n: row[n] for n in names}, "value": value})
                continue
            short = [n for n in names if n != "text"]
            if not all(isinstance(row.get(n), str) and _TEXT.fullmatch(row[n]) for n in short) \
                    or ("text" in names and not (isinstance(row.get("text"), str) and 0 < len(row["text"]) <= NOTE_MAX)):
                raise BackupError(f"{part} row {i + 1} is incomplete or has a field that isn't short text")
            if part == "done" and not _WHEN.fullmatch(row["done_at"]):
                raise BackupError(f"done row {i + 1}: done_at must look like 2026-01-31T12:00:00Z")
            out[part].append({n: row[n] for n in names})
    return out


def with_needs(mode: Mode, done: set[str]) -> set[str]:
    """The done set plus every entry whose needs are met ("any 50 animals"). That is
    worked out each time, never stored, so it follows the entries it counts."""
    met = {i.key for i in mode.checklist_items().values()
           if i.needs and sum(1 for k in i.needs[0] if k in done) >= i.needs[1]}
    return done | met


def summarise(mode: Mode, done: set[str]) -> dict:
    """Roll done items up into per-category, per-checklist and overall progress.

    `done` is what's stored; entries whose needs are met count as done too. Only
    tracked categories count. Done keys for items no longer in the pack are ignored
    rather than deleted, so an item that is removed and later restored keeps its state.
    """
    needs = {i.key: {"have": sum(1 for k in i.needs[0] if k in done), "want": i.needs[1], "ticked": i.key in done}
             for i in mode.checklist_items().values() if i.needs}
    done = with_needs(mode, done)
    per_cat = {}
    total_done = total = 0
    for cat in mode.categories.values():
        if not cat.tracked:
            continue
        keys = [k for k, m in mode.markers.items() if m.category == cat.id]
        n_done = sum(1 for k in keys if k in done)
        # expected_total covers markers nobody has placed yet.
        n_total = max(len(keys), cat.expected_total or 0)
        per_cat[cat.id] = {"done": n_done, "total": n_total, "placed": len(keys)}
        total_done += n_done
        total += n_total
    per_list = {}
    for checklist in mode.checklists.values():
        sections = {}
        for sec in checklist.sections:
            sections[sec.id] = {"done": sum(1 for i in sec.items if i.key in done), "total": len(sec.items)}
        n_done = sum(v["done"] for v in sections.values())
        n_total = sum(v["total"] for v in sections.values())
        per_list[checklist.id] = {"done": n_done, "total": n_total, "sections": sections}
        if checklist.counted:
            total_done += n_done
            total += n_total
    return {
        "done": total_done,
        "total": total,
        "percent": round(100 * total_done / total, 1) if total else 0.0,
        "categories": per_cat,
        "checklists": per_list,
        "needs": needs,
    }
