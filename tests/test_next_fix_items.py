# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""An item's sheet names the missions that unlock it, joined by item code and never by name."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# isort: split
from cairn import inventory, unlocks
from cairn.app import create_app

# isort: split
from next_ui import frontier, page, site
from test_next_fix_mission import jobs
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

# Named here so that pytest finds them in this module.
FIXTURES = (frontier, page, site, jobs, extras)
UNLOCKED = '[data-section="unlocked-by"]'
# The bag's "Coin" is 000000bb; 000000cc is the compendium entry "Old rifle".
COIN = {"en": "Coin", "item": ["0x000000BB"]}
RIFLE = {"en": "Old rifle", "item": ["0x000000CC"]}


@pytest.fixture
def unlocked(jobs: None, extras: None, frontier: Path) -> None:  # noqa: ARG001 (order of writing)
    """Add two guns, one without a code, and what the missions unlock."""
    mode = frontier / "frontier" / "main"
    guns = [
        {"id": "old-rifle", "name": "Old rifle", "save": "compendium:0x000000cc"},
        {"id": "bare", "name": "Coin"},
    ]
    sheet = {"name": "Guns", "sections": [{"id": "all", "name": "All", "items": guns}]}
    (mode / "checklists" / "guns.yaml").write_text(json.dumps(sheet), encoding="utf-8")
    missions = {
        "jobs/ride": {"sold": [COIN, RIFLE], "limited": True},
        "favours/help": {"given": [COIN]},
        "jobs/later": {"sold": [COIN, RIFLE]},
    }
    (mode / unlocks.FILE).write_text(json.dumps({"missions": missions}), encoding="utf-8")
    # Present when the pack loads; a test may rewrite it.
    (mode / "checklists" / "guns.guide.local.json").write_text(
        json.dumps({"items": {"old-rifle": {"how": "Buy it."}}}), encoding="utf-8"
    )


@pytest.mark.usefixtures("unlocked")
def test_the_server_sends_the_codes_apart_from_the_names(tmp_path: Path, frontier: Path) -> None:
    """Names stay as they were; the codes come beside them, in the save's spelling."""
    client = TestClient(create_app(frontier, tmp_path / "codes.db"))
    ride = client.get("/api/games/frontier/modes/main/unlocks").json()["missions"]["jobs/ride"]
    assert ride["sold"] == [{"en": "Coin"}, {"en": "Old rifle"}]
    assert ride["codes"] == {"sold": ["000000bb", "000000cc"]}


def test_a_merged_bag_row_keeps_every_code() -> None:
    """Variants of one name share a row, which still says which codes it holds."""
    local = {"groups": [{"id": "g"}], "places": {}, "items": {}}
    local["items"] = {code: {"name": "Hat"} for code in ("0000000a", "0000000b")}
    stored = json.dumps({"rows": [[10, 1, 1], [11, 1, 1]]})
    (row,) = inventory.view(local, stored, {})["groups"][0]["rows"]
    assert (row["id"], row["also"]) == ("0000000a", ["0000000b"])


@pytest.mark.usefixtures("unlocked")
def test_an_item_says_what_unlocked_it(page: "sync_api.Page", site: str) -> None:
    """Bag row and list entry link by code; every visible mission is listed and opens."""
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks")
    block = _sheet(page, "entry", "item:000000bb").locator(UNLOCKED)
    expect(block.locator("h3")).to_have_text("Unlocked by")
    expect(block.locator("h4")).to_have_text(["For sale after", "You receive in"])
    expect(block.locator("button")).to_have_text(["Ride out", "A hand"])
    expect(block.locator("p")).to_have_text("Some only in certain shops or regions.")
    block = _sheet(page, "entry", "check:guns/old-rifle").locator(UNLOCKED)
    expect(block.locator("h4")).to_have_text(["For sale after"])
    block.get_by_role("button", name="Ride out").click()
    expect(page.locator("#panel h2")).to_have_text("Ride out")


@pytest.mark.usefixtures("unlocked")
def test_a_closed_chapter_gives_no_line_and_no_hint(page: "sync_api.Page", site: str) -> None:
    """The later mission sells both things and neither sheet says so."""
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks")
    for key in ("item:000000bb", "check:guns/old-rifle"):
        sheet = _sheet(page, "entry", key)
        expect(sheet.locator(UNLOCKED + " button").first).to_be_visible()
        expect(sheet).not_to_contain_text("Later ride")
        expect(sheet).not_to_contain_text("later")


@pytest.mark.usefixtures("unlocked")
def test_the_same_name_without_a_code_is_not_a_link(page: "sync_api.Page", site: str) -> None:
    """An entry called like an unlocked item, with no code, says nothing."""
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks")
    sheet = _sheet(page, "entry", "check:guns/bare")
    expect(sheet.locator("h2")).to_have_text("Coin")
    expect(sheet.locator(UNLOCKED)).to_have_count(0)


@pytest.mark.usefixtures("unlocked")
def test_a_reference_links_an_entry_without_a_code(
    page: "sync_api.Page", site: str, frontier: Path
) -> None:
    """The generator's "<list>/<item>" reaches that entry; a closed chapter says nothing."""
    path = frontier / "frontier" / "main" / unlocks.FILE
    bare = {"en": "Coat", "ref": ["guns/bare"]}
    missions = {"jobs/ride": {"given": [bare]}, "jobs/later": {"sold": [bare]}}
    path.write_text(json.dumps({"missions": missions}), encoding="utf-8")
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks")
    block = _sheet(page, "entry", "check:guns/bare").locator(UNLOCKED)
    expect(block.locator("h4")).to_have_text(["You receive in"])
    expect(block.locator("button")).to_have_text(["Ride out"])


@pytest.mark.usefixtures("unlocked")
@pytest.mark.parametrize(
    ("lines", "shown"),
    [
        (['Complete the mission "Ride out" (Chapter 1).'], 0),
        (["Complete the mission 'Ride out'."], 0),
        (['Complete the mission "Ride out" (Chapter 2).'], 1),
        (['Complete the mission "Ride out" and pay $5.'], 1),
        (['Complete the mission "Ride out".', "Have the hat."], 2),
        (['Complete the mission "Later ride".'], 1),
    ],
)
def test_a_requirement_that_only_repeats_the_mission_is_left_out(
    page: "sync_api.Page", site: str, frontier: Path, lines: list[str], shown: int
) -> None:
    """Only when every line says nothing but a mission already named above."""
    guide = frontier / "frontier" / "main" / "checklists" / "guns.guide.local.json"
    guide.write_text(json.dumps({"items": {"old-rifle": {"unlock": lines}}}), encoding="utf-8")
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks && testCtx.store.get().guides")
    sheet = _sheet(page, "entry", "check:guns/old-rifle")
    expect(sheet.locator(UNLOCKED + " button")).to_have_text(["Ride out"])
    expect(sheet.locator('[data-section="needs"] li')).to_have_count(shown)
