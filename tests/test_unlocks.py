# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""What missions unlock, and the ability level a save records."""

import json
import sqlite3
import struct
from http import HTTPStatus
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi.testclient import TestClient

# isort: split
from cairn import saves, unlocks
from cairn.app import create_app

# isort: split
from test_cairn import make_rdr2_save, write_game

KEY = bytes(range(32))
BASE = "/api/games/frontier/modes/main"
LEVELS = [{"about": f"Does {n}", "mission": f"jobs/m{n}"} for n in range(1, 6)]
WORD_FIELD = 0x5BFE3278
SECOND = 2
NOTHING = {"ability": None, "missions": {}}


def with_rewards(save: bytes, word: int | None, field: int = WORD_FIELD) -> bytes:
    """Add a second section to the save, with the script's reward word as the game writes it."""
    cipher = Cipher(algorithms.AES(KEY), modes.ECB())  # noqa: S305 (the game's own save format)
    d = cipher.decryptor()
    plain = bytearray(d.update(save[0x110:]) + d.finalize())
    if word is not None:
        outer, inner = 0x41D6F894, 0x41D6F895
        defs = [(outer, (0x1806E28A, 12, 0, 8, inner), 32), (inner, (field, 5, 0, 8, 0), 24)]
        head, index, body = 12 + 8 * len(defs), b"", b""
        for name, spec, size in defs:
            index += struct.pack(">II", name, head + len(body))
            body += struct.pack(">III", 1, size, 0) + struct.pack(">IBBHI", *spec)
        psch = b"PSCH" + struct.pack(">II", head + len(body), len(defs)) + index + body
        psin = b"PSIN" + struct.pack(">I", 48) + b"p" * 8
        psin += bytes(16) + struct.pack(">I", word) + bytes(12)
        pmap = (
            b"PMAP" + struct.pack(">IIIH6x", 40, 1, 0, 1) + struct.pack(">IIII", outer, 16, 0, 32)
        )
        at = len(plain)
        plain += b"S000" + bytes(12) + psin + pmap + psch + b"ENDS" + bytes(12)
        plain += bytes(-len(plain) % 16)
        struct.pack_into("<I", plain, 16, 1)
        struct.pack_into("<II", plain, 0x14 + 8, at, len(plain) - at - 32)
    e = cipher.encryptor()
    return save[:0x110] + e.update(bytes(plain)) + e.finalize()


@pytest.mark.parametrize(
    ("word", "level"),
    [
        (0b000010, 1),
        (0b1000010, 1),
        (0b000110, 2),
        (0b111110, 5),
        (0b000001, 0),
        (0b001010, None),  # level 3 without level 2: not a level we know
        (0b000100, None),
        (None, None),
    ],
)
def test_the_level_is_the_unbroken_run_of_bits(word: int | None, level: int | None) -> None:
    """A gap in the bits gives no level."""
    assert saves.rdr2_dead_eye(with_rewards(make_rdr2_save(KEY, {"m1": 2}), word), KEY) == level


def test_a_save_without_the_field_has_no_level() -> None:
    """Another word in its place is not read as one."""
    save = with_rewards(make_rdr2_save(KEY, {"m1": 2}), 0b10, field=0x11111111)
    assert saves.rdr2_dead_eye(save, KEY) is None


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """Serve a game whose five missions each raise the ability."""
    monkeypatch.setenv("CAIRN_RDR2_SAVE_KEY", KEY.hex())
    items = [{"id": f"m{n}", "name": f"Job {n}", "save": f"mission:m{n}"} for n in range(1, 6)]
    jobs = {"name": "Jobs", "sections": [{"id": "all", "name": "All", "items": items}]}
    platforms = {"save": {"format": "rdr2"}}
    game = write_game(
        tmp_path / "packs",
        game={"format": 1, "id": "frontier", "name": "Frontier", "platforms": platforms},
        modes={"main": ({"id": "main", "name": "Main"}, {})},
        checklists={"main": {"jobs": jobs}},
    )
    missions = {
        "jobs/m1": {"sold": ["Rope", ""], "given": [{"en": "Hat"}], "limited": True},
        "jobs/m2": {"sold": [], "limited": True},
        "jobs/m3": 1,
    }
    ability = {"name": {"en": "Eye"}, "levels": LEVELS}
    (game / "main" / unlocks.FILE).write_text(
        json.dumps({"ability": ability, "missions": missions}), encoding="utf-8"
    )
    return TestClient(create_app(tmp_path / "packs", tmp_path / "cairn.db"))


def send(client: TestClient, word: int | None, done: int = 1) -> None:
    """Import a save with that reward word and the first `done` missions finished."""
    save = with_rewards(make_rdr2_save(KEY, {f"m{n}": 2 for n in range(1, done + 1)}), word)
    sent = client.post(f"{BASE}/sync/save", content=save)
    assert sent.status_code == HTTPStatus.OK, sent.text


def ability_of(client: TestClient, query: str = "") -> dict | None:
    """Ask for the ability the page would show."""
    return client.get(f"{BASE}/unlocks{query}").json()["ability"]


def test_the_level_follows_each_import(client: TestClient) -> None:
    """Each save replaces the level, also when it has none to give."""
    assert client.get(f"{BASE}/unlocks").json() == {
        "ability": None,
        "missions": {"jobs/m1": {"sold": ["Rope"], "given": [{"en": "Hat"}], "limited": True}},
    }
    send(client, 0b10)
    first = {"name": {"en": "Eye"}, "level": 1, "about": "Does 1", "next": "jobs/m2"}
    assert ability_of(client) == first
    send(client, 0b111110)
    last = {"name": {"en": "Eye"}, "level": 5, "about": "Does 5", "next": None}
    assert ability_of(client) == last
    send(client, 0b001010)
    assert ability_of(client) is None
    send(client, 0b1)  # not earned yet
    assert ability_of(client) is None


def test_each_profile_has_its_own_level(client: TestClient) -> None:
    """One player's save says nothing about another's."""
    send(client, 0b110)
    assert ability_of(client, "?profile=ann") is None
    assert (ability_of(client) or {}).get("level") == SECOND


def test_an_import_from_before_this_version_counts_by_its_missions(
    client: TestClient, tmp_path: Path
) -> None:
    """Without a stored level, the missions the save ticked give it."""
    send(client, 0b10, done=2)
    with sqlite3.connect(tmp_path / "cairn.db") as db:
        gone = db.execute("DELETE FROM settings WHERE key = ?", (unlocks.SETTING,))
        assert gone.rowcount == 1
    assert (ability_of(client) or {}).get("level") == SECOND
    # A mission the player ticked by hand says nothing about the save.
    client.put(f"{BASE}/progress", json={"item": "check:jobs/m3", "done": True})
    assert ability_of(client) is None


def test_missions_ticked_by_hand_give_no_level(client: TestClient) -> None:
    """No save, no level."""
    client.put(f"{BASE}/progress", json={"item": "check:jobs/m1", "done": True})
    assert ability_of(client) is None


def test_a_broken_file_is_ignored(client: TestClient, tmp_path: Path) -> None:
    """A file that cannot be used, or none, shows nothing."""
    path = tmp_path / "packs" / "frontier" / "main" / unlocks.FILE
    send(client, 0b10)
    bad = json.dumps({"ability": {"name": "Eye", "levels": "x"}, "missions": []})
    for text in ("{broken", "[]", bad):
        path.write_text(text, encoding="utf-8")
        assert client.get(f"{BASE}/unlocks").json() == NOTHING
    path.unlink()
    assert client.get(f"{BASE}/unlocks").json() == NOTHING
