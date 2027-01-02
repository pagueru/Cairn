# ruff: noqa: INP001, F811 (tests/ is not a package; fixtures are imported)
"""Browser tests of where a mission starts and who gives it in /next/."""

import json
from pathlib import Path

import pytest
from next_ui import frontier, page, site  # noqa: F401
from test_next_fix_mission import jobs  # noqa: F401
from test_next_panel import _open, _sheet, extras  # noqa: F401

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect


@pytest.fixture
def starts(jobs, frontier: Path) -> None:
    (frontier / "frontier" / "main" / "missions.local.json").write_text(json.dumps({
        "jobs/ride": {"lat": -300, "lng": 400, "approx": True, "camp": True, "giver": "Ann"},
        "jobs/later": {"lat": -120, "lng": 220, "giver": "Secret Bob"},
        "favours/help": {"lat": -130, "lng": 230},
    }))


def test_a_mission_shows_where_it_starts_without_adding_a_pin(starts, page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:jobs/ride")
    start = sheet.locator('[data-section="start"]')
    expect(start.locator("p")).to_have_text(
        ["Approximate place", "At the camp, which moves as the story goes on."])
    expect(sheet.locator('[data-section="mission"]')).to_contain_text("Given by: Ann")
    pins = page.evaluate("testCtx.store.get().view.markers.length")
    start.get_by_role("button", name="Show on the map").click()
    expect(page.locator(".place-mark")).to_have_count(1)
    centre = page.evaluate("testCtx.mapView().centre")
    assert (round(centre["lat"]), round(centre["lng"])) == (-300, 400)
    assert page.evaluate("testCtx.store.get().view.markers.length") == pins
    sheet = _sheet(page, "entry", "check:favours/help")
    expect(page.locator(".place-mark")).to_have_count(0)
    expect(sheet.locator('[data-section="start"] p')).to_have_count(0)
    expect(sheet).not_to_contain_text("Given by")


def test_a_closed_chapter_says_neither(starts, page, site: str) -> None:
    _open(page, site)
    page.evaluate("testCtx.openPanel({ type: 'entry', key: 'check:jobs/later' })")
    expect(page.locator("#panel")).to_contain_text("This is not available yet.")
    expect(page.locator("#panel")).not_to_contain_text("Secret Bob")
    expect(page.locator('[data-section="start"]')).to_have_count(0)
