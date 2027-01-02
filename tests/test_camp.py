# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""The camp's upgrades: what a save says was bought and when that is shown."""

import json
import struct
from http import HTTPStatus
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi.testclient import TestClient

# isort: split
from cairn import camp, saves
from cairn.app import create_app

# isort: split
from test_cairn import make_rdr2_save, write_game

KEY = bytes(range(32))
BASE = "/api/games/frontier/modes/main"
IDS = list(saves.RDR2_CAMP_UPGRADES)
EMPTY = dict.fromkeys(IDS, 1)
SINGLE = {"coop", "boat", "leather-tools", "horse-station"}
FULL_WAGON = 4


def with_camp(save: bytes, values: dict[str, int], holder: int = saves.RDR2_CAMP) -> bytes:
    """Add a script section to the save with these raw values in the camp's fields."""
    cipher = Cipher(algorithms.AES(KEY), modes.ECB())  # noqa: S305 (the game's own save format)
    d = cipher.decryptor()
    plain = bytearray(d.update(save[0x110:]) + d.finalize())
    outer, inner, size = 0x41D6F894, 0xA1, 8 * len(values)
    fields = [(saves.RDR2_CAMP_UPGRADES[name][0], 5, 0, 8 * i, 0) for i, name in enumerate(values)]
    defs = [(outer, [(holder, 12, 0, 8, inner)], size + 8), (inner, fields, size)]
    head, index, body = 12 + 8 * len(defs), b"", b""
    for name, rows, length in defs:
        index += struct.pack(">II", name, head + len(body))
        body += struct.pack(">III", len(rows), length, 0)
        body += b"".join(struct.pack(">IBBHI", *row) for row in rows)
    psch = b"PSCH" + struct.pack(">II", head + len(body), len(defs)) + index + body
    cells = b"".join(struct.pack(">II", value, 0) for value in values.values())
    psin = b"PSIN" + struct.pack(">I", 24 + size) + b"p" * 8 + bytes(8) + cells
    pmap = (
        b"PMAP" + struct.pack(">IIIH6x", 40, 1, 0, 1) + struct.pack(">IIII", outer, 16, 0, size + 8)
    )
    at = len(plain)
    plain += b"S000" + bytes(12) + psin + pmap + psch + b"ENDS" + bytes(12)
    plain += bytes(-len(plain) % 16)
    struct.pack_into("<I", plain, 16, 1)
    struct.pack_into("<II", plain, 0x14 + 8, at, len(plain) - at - 32)
    e = cipher.encryptor()
    return save[:0x110] + e.update(bytes(plain)) + e.finalize()


def a_save(values: dict[str, int] | None, *done: str) -> bytes:
    """Make a save with these missions finished and, unless None, these camp values."""
    save = make_rdr2_save(KEY, dict.fromkeys(("intro", *done), 2))
    return save if values is None else with_camp(save, EMPTY | values)


def test_values_become_times_bought() -> None:
    """Wagons go up one by one; a single purchase has its own final value."""
    bought = saves.rdr2_camp(
        a_save({"provisions": 2, "lodging": 4, "coop": 4, "horse-station": 2}), KEY
    )
    expected = {"provisions": 1, "lodging": 3, "coop": 1, "horse-station": 1}
    assert bought == dict.fromkeys(IDS, 0) | expected


@pytest.mark.parametrize(
    "values",
    [
        {"provisions": 0},
        {"ammunition": 5},
        {"medicine": 0x04000000},
        {"leather-tools": 2},  # what a later camp fills in by itself
        {"coop": 3},
        {"horse-station": 4},
    ],
)
def test_a_value_no_purchase_gives_reads_as_nothing(values: dict[str, int]) -> None:
    """One odd field is enough: the others are not to be trusted either."""
    assert saves.rdr2_camp(a_save(values), KEY) is None


def test_another_layout_reads_as_nothing() -> None:
    """Neither the section, the struct nor a field may be missing."""
    plain = make_rdr2_save(KEY, {"intro": 2})
    assert saves.rdr2_camp(plain, KEY) is None
    assert saves.rdr2_camp(with_camp(plain, EMPTY, holder=0x1234), KEY) is None
    short = {name: 1 for name in IDS if name != "boat"}
    assert saves.rdr2_camp(with_camp(plain, short), KEY) is None


def camp_file() -> dict:
    """Write up a ledger with every upgrade the reader knows."""
    upgrades = []
    for name in IDS:
        steps = [{"price": f"${n}", "about": f"{name} {n}"} for n in range(1, 4)]
        upgrades.append({"id": name, "name": name, "steps": steps[: 1 if name in SINGLE else 3]})
    upgrades[IDS.index("boat")]["from"] = "c2"
    return {
        "name": {"en": "Ledger"},
        "mission": "jobs/debt",
        "until": ["jobs/move", "jobs/late"],
        "upgrades": upgrades,
    }


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """Serve a game whose camp has a ledger."""
    monkeypatch.setenv("CAIRN_RDR2_SAVE_KEY", KEY.hex())
    items = [
        {"id": n, "name": n, "save": f"mission:{n}"} for n in ("intro", "debt", "move", "late")
    ]
    jobs = {"name": "Jobs", "sections": [{"id": "all", "name": "All", "items": items}]}
    game = write_game(
        tmp_path / "packs",
        game={
            "format": 1,
            "id": "frontier",
            "name": "Frontier",
            "platforms": {"save": {"format": "rdr2"}},
        },
        modes={"main": ({"id": "main", "name": "Main"}, {})},
        checklists={"main": {"jobs": jobs}},
    )
    (game / "main" / camp.FILE).write_text(json.dumps(camp_file()), encoding="utf-8")
    return TestClient(create_app(tmp_path / "packs", tmp_path / "cairn.db"))


def send(client: TestClient, save: bytes, query: str = "") -> None:
    """Import a save, which has to work whatever its camp looks like."""
    sent = client.post(f"{BASE}/sync/save{query}", content=save)
    assert sent.status_code == HTTPStatus.OK, sent.text


def camp_of(client: TestClient, query: str = "") -> dict[str, dict] | None:
    """Ask for the upgrades the page would show, by name."""
    rows = client.get(f"{BASE}/unlocks{query}").json().get("camp")
    return None if rows is None else {row["name"]: row for row in rows}


def test_each_import_says_what_was_bought(client: TestClient) -> None:
    """An upgrade comes with its count and only the next step; the last one has no next."""
    assert camp_of(client) is None
    send(client, a_save({"provisions": 2, "leather-tools": 4}, "debt"))
    rows = camp_of(client) or {}
    assert list(rows) == IDS
    assert rows["provisions"] == {
        "name": "provisions",
        "bought": 1,
        "steps": 3,
        "next": {"price": "$2", "about": "provisions 2"},
    }
    assert (rows["leather-tools"]["bought"], rows["leather-tools"]["next"]) == (1, None)
    assert rows["boat"]["from"] == "c2"
    send(client, a_save({"provisions": FULL_WAGON}, "debt"))
    assert (camp_of(client) or {})["provisions"]["next"] is None
    assert camp_of(client, "?profile=ann") is None


def test_the_ledger_opens_with_its_mission_or_a_purchase(client: TestClient) -> None:
    """Before either there is nothing to say."""
    send(client, a_save({}))
    assert camp_of(client) is None
    send(client, a_save({"ammunition": 2}))
    assert camp_of(client)
    send(client, a_save({}, "debt"))
    assert camp_of(client)


@pytest.mark.parametrize("last", ["move", "late"])
def test_it_goes_away_once_the_save_stops_telling(client: TestClient, last: str) -> None:
    """A mission past the camp's time ends it, also with values that look fine."""
    send(client, a_save({"coop": 4}, "debt"))
    assert camp_of(client)
    send(client, a_save({"coop": 4}, "debt", last))
    assert camp_of(client) is None


@pytest.mark.parametrize("values", [None, {"leather-tools": 2}])
def test_an_unreadable_camp_clears_the_old_one(
    client: TestClient, values: dict[str, int] | None
) -> None:
    """The marks still import, and the last camp does not pass for the current one."""
    send(client, a_save({"coop": 4}, "debt"))
    send(client, a_save(values, "debt"))
    assert camp_of(client) is None


def test_a_reader_that_fails_does_not_stop_the_import(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whatever goes wrong in it, the import goes on."""

    def broken(_data: bytes, _key: bytes) -> None:
        raise ZeroDivisionError

    monkeypatch.setitem(saves.CAMP_READERS, "rdr2", (broken, lambda: KEY))
    send(client, a_save({"coop": 4}, "debt"))
    assert camp_of(client) is None


def test_the_mission_says_it_opens_the_ledger(client: TestClient, tmp_path: Path) -> None:
    """Also before any save, next to what unlocks.local.json says of it."""
    assert client.get(f"{BASE}/unlocks").json()["missions"] == {
        "jobs/debt": {"camp": {"en": "Ledger"}}
    }
    path = tmp_path / "packs" / "frontier" / "main" / "unlocks.local.json"
    path.write_text(json.dumps({"missions": {"jobs/debt": {"given": ["Hat"]}}}), encoding="utf-8")
    got = client.get(f"{BASE}/unlocks").json()["missions"]["jobs/debt"]
    assert got["camp"] == {"en": "Ledger"}
    assert got["given"]


def test_a_file_that_does_not_fit_shows_nothing(client: TestClient, tmp_path: Path) -> None:
    """A broken part, fewer steps than were bought or an unknown upgrade: no block."""
    send(client, a_save({"provisions": FULL_WAGON}, "debt"))
    path = tmp_path / "packs" / "frontier" / "main" / camp.FILE
    good = camp_file()
    first = good["upgrades"][0]
    bad = [
        {**good, "until": None},
        {**good, "until": [1]},
        {**good, "mission": 3},
        {**good, "name": ""},
        {**good, "upgrades": 5},
        {**good, "upgrades": [*good["upgrades"], 7]},
        {**good, "upgrades": [{**first, "steps": [{"price": "$1"}]}]},
        {**good, "upgrades": [{**first, "steps": first["steps"][:2]}]},
        {**good, "upgrades": [{**first, "id": "sauna"}]},
    ]
    for text in ("{broken", "[]", "null", *map(json.dumps, bad)):
        path.write_text(text, encoding="utf-8")
        assert camp_of(client) is None, text
    path.write_text(json.dumps(good), encoding="utf-8")
    assert camp_of(client)
    path.unlink()
    assert client.get(f"{BASE}/unlocks").json() == {"ability": None, "missions": {}}
