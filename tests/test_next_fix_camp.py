# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""Browser tests of the camp's upgrades in /next/."""

import json
from pathlib import Path

import pytest

# isort: split
from next_ui import frontier, page, site
from test_next_fix_mission import jobs
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

# Named here so that pytest finds them in this module.
FIXTURES = (frontier, page, site, jobs, extras)
WAGON = {
    "name": {"en": "Food wagon", "pt-BR": "Carroça"},
    "bought": 1,
    "steps": 3,
    "next": {"price": {"en": "$45"}, "about": "Adds sweets."},
}
TOOLS = {"name": "Leather tools", "bought": 1, "steps": 1, "next": None}
COOP = {
    "name": "Chicken coop",
    "bought": 0,
    "steps": 1,
    "next": {"price": "$175", "about": "Better stew."},
}
BOAT = {**COOP, "name": "Old boat", "from": "c2"}


def _now(page: "sync_api.Page", site: str, upgrades: list[dict] | None) -> "sync_api.Locator":
    """Open the Now screen with these upgrades and give the camp's block."""
    body = {"ability": None, "missions": {}} | ({"camp": upgrades} if upgrades else {})
    page.unroute("**/modes/main/unlocks")
    page.route("**/modes/main/unlocks", lambda r: r.fulfill(json=body))
    _open(page, site)
    page.get_by_role("button", name="Now", exact=True).click()
    page.wait_for_function("testCtx.store.get().unlocks")
    expect(page.locator('[data-block="changed"]')).to_be_visible()
    return page.locator('[data-block="camp"]')


def test_what_is_missing_comes_first(page: "sync_api.Page", site: str) -> None:
    """Each upgrade to buy has its price and effect; the bought ones are one line."""
    block = _now(page, site, [TOOLS, WAGON, COOP])
    expect(block.locator("h2")).to_have_text("Camp")
    rows = block.locator(".now-row")
    expect(rows).to_have_count(2)
    expect(rows.nth(0)).to_contain_text("Food wagon · level 2 of 4")
    expect(rows.nth(0)).to_contain_text("Adds sweets.")
    expect(rows.nth(0).locator(".price")).to_have_text("$45for level 3")
    expect(rows.nth(1)).not_to_contain_text("level")
    expect(rows.nth(1).locator(".price")).to_have_text("$175")
    expect(block.locator(".bought")).to_have_text("Already bought: Leather tools")


def test_an_upgrade_of_a_closed_chapter_is_not_named(page: "sync_api.Page", site: str) -> None:
    """It shows once its level is reached, and alone it makes no block."""
    block = _now(page, site, [COOP, BOAT])
    expect(block.locator(".now-row")).to_have_count(1)
    assert "Old boat" not in page.content()
    expect(_now(page, site, [BOAT])).to_have_count(0)


def test_nothing_from_the_save_shows_nothing(page: "sync_api.Page", site: str) -> None:
    """No upgrades, no block."""
    expect(_now(page, site, None)).to_have_count(0)


@pytest.mark.usefixtures("jobs")
def test_the_mission_says_it_opens_the_ledger(
    page: "sync_api.Page", site: str, frontier: Path
) -> None:
    """From the file, with no save imported."""
    step = {"price": "$1", "about": "x"}
    ledger = {
        "name": {"en": "Camp ledger"},
        "mission": "jobs/ride",
        "until": [],
        "upgrades": [{"id": "coop", "name": "Coop", "steps": [step]}],
    }
    path = frontier / "frontier" / "main" / "camp.local.json"
    path.write_text(json.dumps(ledger), encoding="utf-8")
    _open(page, site)
    page.wait_for_function("testCtx.store.get().unlocks")
    block = _sheet(page, "entry", "check:jobs/ride").locator('[data-section="unlocks"]')
    expect(block.locator("h4")).to_have_text(["At the camp"])
    expect(block.locator("li")).to_have_text(["Camp ledger"])
