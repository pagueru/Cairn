# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""Browser tests of what a mission unlocks and of the ability level in /next/."""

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
LOADED = "testCtx.store.get().unlocks"


@pytest.fixture
def unlocked(jobs: None, frontier: Path) -> None:  # noqa: ARG001 (written after the jobs list)
    """Write what the test missions unlock."""
    missions = {
        "jobs/ride": {
            "sold": [{"en": "Long rifle", "pt-BR": "Rifle longo"}, "Rope"],
            "given": ["Hat"],
            "limited": True,
        },
        "jobs/later": {"sold": ["Secret horse"]},
        "favours/help": {"given": ["Coin"]},
    }
    path = frontier / "frontier" / "main" / "unlocks.local.json"
    path.write_text(json.dumps({"missions": missions}), encoding="utf-8")


def _ability(page: "sync_api.Page", level: int, following: str | None = None) -> None:
    """Answer the page with this level and the mission of the next one."""
    ability = {
        "name": {"en": "Eagle sense"},
        "about": "Marks targets.",
        "level": level,
        "next": following,
    }
    body = {"ability": ability, "missions": {}}
    page.route("**/modes/main/unlocks", lambda r: r.fulfill(json=body))


def _now(page: "sync_api.Page", site: str) -> "sync_api.Locator":
    """Open the Now screen and give the ability's block."""
    _open(page, site)
    page.get_by_role("button", name="Now", exact=True).click()
    expect(page.locator('[data-block="changed"]')).to_be_visible()
    return page.locator('[data-block="ability"]')


@pytest.mark.usefixtures("unlocked")
def test_a_mission_says_what_it_unlocks(page: "sync_api.Page", site: str) -> None:
    """What is sold and what is given come apart; nothing to say, no section."""
    _open(page, site)
    page.wait_for_function(LOADED)
    block = _sheet(page, "entry", "check:jobs/ride").locator('[data-section="unlocks"]')
    expect(block.locator("h3")).to_have_text("Unlocks")
    expect(block.locator("h4")).to_have_text(["For sale after this mission", "You receive"])
    expect(block.locator("li")).to_have_text(["Long rifle", "Rope", "Hat"])
    expect(block.locator("p")).to_have_text("Some only in certain shops or regions.")
    block = _sheet(page, "entry", "check:favours/help").locator('[data-section="unlocks"]')
    expect(block.locator("h4")).to_have_text(["You receive"])
    expect(block.locator("p")).to_have_count(0)
    sheet = _sheet(page, "entry", "check:relics/lost-ring")
    expect(sheet.locator('[data-section="unlocks"]')).to_have_count(0)


@pytest.mark.usefixtures("unlocked")
def test_a_closed_chapter_keeps_what_it_unlocks(page: "sync_api.Page", site: str) -> None:
    """The names of a closed mission's unlocks reach neither the page nor the entities."""
    _open(page, site)
    page.wait_for_function(LOADED)
    page.evaluate("testCtx.openPanel({ type: 'entry', key: 'check:jobs/later' })")
    expect(page.locator("#panel")).to_contain_text("This is not available yet.")
    expect(page.locator('[data-section="unlocks"]')).to_have_count(0)
    assert "Secret horse" not in page.evaluate("JSON.stringify(testCtx.entities.all())")
    assert "Secret horse" not in page.content()


@pytest.mark.usefixtures("jobs")
def test_now_shows_the_level_and_the_mission_of_the_next(page: "sync_api.Page", site: str) -> None:
    """The next level's mission opens its sheet."""
    _ability(page, 1, "jobs/ride")
    block = _now(page, site)
    expect(block.locator("h2")).to_have_text("Eagle sense: level 1")
    expect(block.locator("p")).to_have_text("Marks targets.")
    expect(block.locator("button")).to_contain_text("Next level")
    block.get_by_role("button", name="Ride out").click()
    expect(page.locator("#panel h2")).to_have_text("Ride out")


@pytest.mark.usefixtures("jobs")
def test_a_next_level_in_a_closed_chapter_is_not_named(page: "sync_api.Page", site: str) -> None:
    """A closed mission is only said to come later."""
    _ability(page, 2, "jobs/later")
    block = _now(page, site)
    expect(block).to_contain_text("In a later chapter")
    expect(block).not_to_contain_text("Later ride")
    expect(block.locator("button")).to_have_count(0)


@pytest.mark.usefixtures("jobs")
def test_the_last_level_has_no_next(page: "sync_api.Page", site: str) -> None:
    """At the top there is only the level."""
    _ability(page, 5)
    block = _now(page, site)
    expect(block.locator("h2")).to_have_text("Eagle sense: level 5")
    expect(block.locator(".now-row")).to_have_count(0)


@pytest.mark.usefixtures("unlocked")
def test_no_level_shows_nothing(page: "sync_api.Page", site: str) -> None:
    """Without a level from a save the block is not there."""
    block = _now(page, site)
    page.wait_for_function(LOADED)
    expect(block).to_have_count(0)


@pytest.mark.usefixtures("jobs")
def test_an_import_brings_the_new_level(page: "sync_api.Page", site: str) -> None:
    """Reloading after an import reads the level again."""
    _ability(page, 1, "jobs/ride")
    block = _now(page, site)
    expect(block.locator("h2")).to_have_text("Eagle sense: level 1")
    page.unroute("**/modes/main/unlocks")
    _ability(page, 2, "jobs/later")
    page.evaluate("testCtx.reload()")
    expect(block.locator("h2")).to_have_text("Eagle sense: level 2")
