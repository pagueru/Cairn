# ruff: noqa: INP001, F811, RUF100 (tests/ is not a package; fixtures are imported)
"""Browser tests of where a mission starts, where a thing lies and who gives a mission in /next/."""

import json
from pathlib import Path

import pytest
import yaml

# isort: split
from next_ui import frontier, page, site
from test_next_fix_mission import jobs
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect


@pytest.fixture
def starts(request: pytest.FixtureRequest, frontier: Path) -> None:
    """A places file for the jobs of the mission tests."""
    request.getfixturevalue("jobs")
    (frontier / "frontier" / "main" / "places.local.json").write_text(
        json.dumps(
            {
                "jobs/ride": {
                    "lat": -300,
                    "lng": 400,
                    "approx": True,
                    "camp": True,
                    "giver": "Ann",
                },
                "jobs/later": {"lat": -120, "lng": 220, "giver": "Secret Bob"},
                "favours/help": {"lat": -130, "lng": 230},
                "relics/lost-ring": {"lat": -300, "lng": 400},
            }
        )
    )


@pytest.fixture
def closed_region(frontier: Path) -> None:
    """Close a square around two of the places until the second level."""
    mode = frontier / "frontier" / "main" / "mode.yaml"
    data = yaml.safe_load(mode.read_text())
    data["spoiler_areas"] = [
        {
            "map": "plains",
            "spoiler": "c2",
            "polygon": [[-350, 350], [-350, 450], [-250, 450], [-250, 350]],
        }
    ]
    mode.write_text(yaml.safe_dump(data))


@pytest.mark.usefixtures("starts")
def test_a_mission_shows_where_it_starts_without_adding_a_pin(
    page: "sync_api.Page", site: str
) -> None:
    """The button marks the place for as long as the sheet is open."""
    _open(page, site)
    sheet = _sheet(page, "entry", "check:jobs/ride")
    start = sheet.locator('[data-section="place"]')
    expect(start.locator("p")).to_have_text(["Approximate place", "At the camp"])
    expect(sheet.locator('[data-section="mission"]')).to_contain_text("Given by: Ann")
    pins = page.evaluate("testCtx.store.get().view.markers.length")
    start.get_by_role("button", name="Show on the map").click()
    expect(page.locator(".place-mark")).to_have_count(1)
    centre = page.evaluate("testCtx.mapView().centre")
    assert (round(centre["lat"]), round(centre["lng"])) == (-300, 400)
    assert page.evaluate("testCtx.store.get().view.markers.length") == pins
    sheet = _sheet(page, "entry", "check:favours/help")
    expect(page.locator(".place-mark")).to_have_count(0)
    expect(sheet.locator('[data-section="place"] p')).to_have_count(0)
    expect(sheet).not_to_contain_text("Given by")


@pytest.mark.usefixtures("starts")
def test_a_closed_chapter_says_neither(page: "sync_api.Page", site: str) -> None:
    """A mission of a later chapter shows no start and no giver."""
    _open(page, site)
    page.evaluate("testCtx.openPanel({ type: 'entry', key: 'check:jobs/later' })")
    expect(page.locator("#panel")).to_contain_text("This is not available yet.")
    expect(page.locator("#panel")).not_to_contain_text("Secret Bob")
    expect(page.locator('[data-section="place"]')).to_have_count(0)
    page.evaluate("testCtx.setReveal('c2')")
    expect(page.locator("#panel")).to_contain_text("Given by: Secret Bob")
    expect(page.locator('[data-section="place"]')).to_have_count(1)


@pytest.mark.usefixtures("starts")
def test_a_thing_says_where_to_find_it(page: "sync_api.Page", site: str) -> None:
    """An entry that is no mission says where to find it."""
    _open(page, site)
    place = _sheet(page, "entry", "check:relics/lost-ring").locator('[data-section="place"]')
    expect(place.locator("h3")).to_have_text("Where to find")
    place.get_by_role("button", name="Show on the map").click()
    expect(page.locator(".place-mark")).to_have_count(1)


@pytest.mark.usefixtures("closed_region", "starts")
def test_a_place_in_a_closed_region_is_not_offered(page: "sync_api.Page", site: str) -> None:
    """No place and no button while its region is closed."""
    _open(page, site)
    assert page.evaluate("testCtx.store.get().hideLater")
    for key in ("check:jobs/ride", "check:relics/lost-ring"):
        sheet = _sheet(page, "entry", key)
        expect(sheet.locator("h2")).to_be_visible()
        expect(sheet.locator('[data-section="place"]')).to_have_count(0)
        expect(sheet.locator('[data-focus="place"]')).to_have_count(0)
    # Revealing the region brings the place back, so the absence above was the region's doing.
    page.evaluate("testCtx.setReveal('c2')")
    expect(page.locator('[data-section="place"]')).to_have_count(1)
