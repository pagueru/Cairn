# ruff: noqa: INP001, F811, RUF100 (tests/ is not a package; fixtures are imported)
"""Browser tests of a mission that starts by itself, with the game or after another, in /next/."""

import json
from pathlib import Path

import pytest

# isort: split
from next_ui import frontier, page, site
from test_next_fix_mission import jobs
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect


@pytest.fixture
def chain(request: pytest.FixtureRequest, frontier: Path) -> None:
    """One job starts with the game; another follows a job of a later chapter."""
    request.getfixturevalue("jobs")
    (frontier / "frontier" / "main" / "places.local.json").write_text(
        json.dumps({"jobs/ride": {"after": "new-game"}, "favours/help": {"after": "jobs/later"}})
    )


@pytest.mark.usefixtures("chain")
def test_a_mission_that_starts_with_the_game_says_so(page: "sync_api.Page", site: str) -> None:
    """There is no place to show, only the sentence."""
    _open(page, site)
    start = _sheet(page, "entry", "check:jobs/ride").locator('[data-section="place"]')
    expect(start.locator("p")).to_have_text("Starts with the game")
    expect(start.get_by_role("button")).to_have_count(0)


@pytest.mark.usefixtures("chain")
def test_a_mission_names_the_one_it_follows_once_it_is_revealed(
    page: "sync_api.Page", site: str
) -> None:
    """No line while the previous mission's chapter is closed; then its name opens its sheet."""
    _open(page, site)
    sheet = _sheet(page, "entry", "check:favours/help")
    expect(sheet.locator("h2")).to_have_text("A hand")
    expect(sheet.locator('[data-section="place"]')).to_have_count(0)
    expect(sheet).not_to_contain_text("Later ride")
    page.evaluate("testCtx.setReveal('c2')")
    start = page.locator('#panel [data-section="place"]')
    expect(start.locator("p")).to_have_text("Starts right after Later ride")
    start.get_by_role("button", name="Later ride").click()
    expect(page.locator("#panel h2")).to_have_text("Later ride")
