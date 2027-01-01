# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
# ruff: noqa: F811 (pytest takes the imported fixtures by argument name)
from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

import pytest
from next_ui import frontier, open_next, page, site
from playwright.sync_api import expect

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page

CORNERS = 4
ANIMALS = {"name": "Animals", "sections": [{"id": "all", "name": "All", "items": [
    {"id": "ant", "name": "Ant"}, {"id": "deer", "name": "Deer"}, {"id": "wolf", "name": "Wolf"},
]}]}
POINTS = {
    "ant": [[-90, 90], [-95, 95], [-100, 105]],
    "deer": [[-100, 100], [-120, 130], [-300, 700]],
    "wolf": [[-300, 700]],
}
GUIDE = {"items": {"map-piece": {"ingredients": [
    {"id": "pelt", "name": "Pelt", "qty": 1, "where": {"checklist": "animals", "item": "deer"}},
]}}}
AREAS = {
    "types": [{
        "id": "game", "name": "Game", "on": True,
        "entries": ["animals/ant", "animals/deer", "animals/wolf"],
    }],
    "regions": [{
        "id": "west", "name": "West Flats",
        "polygons": [[[0, 0], [0, 250], [-600, 250], [-600, 0]]],
    }],
}


@pytest.fixture(autouse=True)
def extras(frontier: Path) -> None:
    mode = frontier / "frontier" / "main"
    lists = mode / "checklists"
    (lists / "animals.yaml").write_text(json.dumps(ANIMALS))
    (lists / "animals.locations.json").write_text(json.dumps(POINTS))
    (lists / "relics.guide.local.json").write_text(json.dumps(GUIDE))
    (mode / "areas.local.json").write_text(json.dumps(AREAS))


def start(page: Page, site: str) -> None:
    def expose(route) -> None:  # noqa: ANN001
        response = route.fetch()
        loop = "for (const [selector, mount] of fronts)"
        body = response.text().replace(loop, f"window.testCtx = ctx;\n  {loop}")
        route.fulfill(response=response, body=body)

    def expose_map(route) -> None:  # noqa: ANN001
        response = route.fetch()
        call = "    addBase();\n"
        body = response.text().replace(call, "    window.testMap = map;\n" + call)
        route.fulfill(response=response, body=body)

    page.route("**/next/js/main.js", expose)
    page.route("**/next/js/map/map.js", expose_map)
    open_next(page, site)
    page.wait_for_function("() => { const s = testCtx.store.get(); return s.areas && s.guides }")


def look(page: Page, lat: int, lng: int, zoom: int = 2) -> None:
    page.evaluate(f"() => testMap.setView([{lat}, {lng}], {zoom}, {{ animate: false }})")


def here(page: Page):  # noqa: ANN201
    page.locator("#here").click()
    return page.locator(".panel-area")


def test_slash_focuses_enter_opens(page: Page, site: str) -> None:
    start(page, site)
    box = page.get_by_role("combobox")
    expect(box).to_have_attribute("placeholder", "Search animals, items, missions or places")
    page.keyboard.press("/")
    expect(box).to_be_focused()
    expect(box).to_have_value("")
    page.keyboard.type("old co")
    expect(page.get_by_role("option")).to_have_count(1)
    expect(page.get_by_role("option")).to_contain_text("missing")
    page.keyboard.press("Enter")
    expect(page.locator(".panel-sheet h2")).to_have_text("Old coin")
    expect(page.get_by_role("listbox")).to_be_hidden()
    page.keyboard.press("Escape")
    expect(box).to_be_focused()
    page.keyboard.type("/")  # typing in a field keeps the character
    expect(box).to_have_value("old co/")


def test_arrows_move_the_choice(page: Page, site: str) -> None:
    start(page, site)
    box = page.get_by_role("combobox")
    box.fill("o")
    options = page.get_by_role("option")
    expect(options.nth(0)).to_have_attribute("aria-selected", "true")
    box.press("ArrowDown")
    expect(options.nth(1)).to_have_attribute("aria-selected", "true")
    expect(box).to_have_attribute("aria-activedescendant", options.nth(1).get_attribute("id"))
    box.press("ArrowUp")
    box.press("ArrowUp")
    expect(options.last).to_have_attribute("aria-selected", "true")
    box.press("Escape")
    expect(page.get_by_role("listbox")).to_be_hidden()
    expect(box).to_have_attribute("aria-expanded", "false")


def test_empty_search_explains(page: Page, site: str) -> None:
    start(page, site)
    page.get_by_role("combobox").fill("zzzz")
    expect(page.locator("#search-slot")).to_contain_text("Nothing found")
    expect(page.get_by_role("option")).to_have_count(0)


def test_here_follows_the_screen(page: Page, site: str) -> None:
    asked = []
    page.on("request", lambda r: asked.append(r.url) if "/lives-here" in r.url else None)
    start(page, site)
    look(page, -100, 100)
    panel = here(page)
    expect(page.locator("#here")).to_have_attribute("aria-pressed", "true")
    expect(panel).to_contain_text("Rib")
    expect(panel).not_to_contain_text("Femur")
    panel.get_by_role("button", name="Animals and plants").click()
    expect(panel.locator('[data-species="animals/deer"]')).to_contain_text("2 points")
    expect(panel.locator('[data-species="animals/wolf"]')).to_have_count(0)
    page.wait_for_timeout(500)
    before = len(asked)
    look(page, -300, 700)
    expect(panel.locator('[data-species="animals/wolf"]')).to_have_count(1)
    page.wait_for_timeout(500)
    assert len(asked) == before + 1
    assert "south=" in asked[-1]
    panel.get_by_role("button", name=re.compile("^Left to find")).click()
    expect(panel).not_to_contain_text("Rib")
    panel.get_by_role("button", name="Close").click()
    expect(panel).to_be_hidden()
    expect(page.locator("#here")).to_have_attribute("aria-pressed", "false")


def test_here_by_region(page: Page, site: str) -> None:
    start(page, site)
    look(page, -300, 700)
    panel = here(page)
    panel.get_by_label("Area").select_option(label="West Flats")
    expect(panel).to_contain_text("Rib")
    expect(panel).to_contain_text("Old coin")
    expect(panel).not_to_contain_text("Femur")
    with page.expect_request("**/lives-here?*region=west*"):
        panel.get_by_role("button", name="Animals and plants").click()
    expect(panel.locator('[data-species="animals/ant"]')).to_contain_text("3 points")
    expect(panel.locator('[data-species="animals/wolf"]')).to_have_count(0)


def test_here_lists_what_recipes_need_first(page: Page, site: str) -> None:
    start(page, site)
    look(page, -100, 100)
    panel = here(page)
    panel.get_by_role("button", name="Animals and plants").click()
    rows = panel.locator("[data-species]")
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text("Deer")  # fewer points than the ants, but a recipe wants it
    expect(rows.first).to_contain_text("Needed for Map piece")
    panel.get_by_role("searchbox").fill("an")
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("Ant")


def test_here_turns_on_only_the_area(page: Page, site: str) -> None:
    start(page, site)
    look(page, -100, 100)
    panel = here(page)
    panel.get_by_role("button", name="Animals and plants").click()
    deer = panel.locator('[data-species="animals/deer"]')
    deer.click()
    expect(deer).to_have_attribute("aria-pressed", "true")
    within = "() => testCtx.store.get().species.get('animals/deer')?.within"
    assert len(page.evaluate(within)["polygons"][0]) == CORNERS
    panel.get_by_role("button", name="All points").click()
    page.wait_for_function("() => testCtx.store.get().species.get('animals/deer').within === null")
    panel.get_by_role("combobox", name="Area").select_option("west")
    deer.click()  # on: a second click turns it off
    page.wait_for_function("() => !testCtx.store.get().species.has('animals/deer')")


def test_without_areas_only_the_screen(page: Page, site: str, frontier: Path) -> None:
    (frontier / "frontier" / "main" / "areas.local.json").unlink()
    open_next(page, site)
    panel = here(page)
    expect(panel).to_contain_text("Left to find")
    expect(panel.get_by_role("button", name="Animals and plants")).to_have_count(0)
    expect(panel.get_by_label("Area")).to_be_hidden()
