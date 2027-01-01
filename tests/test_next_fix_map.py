# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
# ruff: noqa: F811 (pytest takes the imported fixtures by argument name)
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from next_ui import open_next, page, site  # noqa: F401
from playwright.sync_api import expect

from test_next_edit import click_empty_map, edit_on
from test_next_map import base_frontier, front, frontier, start  # noqa: F401

if TYPE_CHECKING:
    from playwright.sync_api import Page

# A small region in the bottom left corner of the test map.
AREAS = {"regions": [{
    "id": "corner", "name": "Corner",
    "polygons": [[[-450, 50], [-450, 200], [-550, 200], [-550, 50]]],
}]}


@pytest.fixture
def regions(frontier: Path) -> None:
    (frontier / "frontier" / "main" / "areas.local.json").write_text(json.dumps(AREAS))


@pytest.fixture
def editing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CAIRN_EDITING", "1")


def centre(page: Page) -> dict:
    return page.evaluate("() => { const c = testCtx.map.centre(); return [c.lat, c.lng]; }")


def test_picking_a_region_frames_it_once(page: Page, regions: None, site: str) -> None:
    counted = []
    page.on("request", lambda r: counted.append(r.url) if "/lives-here" in r.url else None)
    start(page, site)
    page.locator("#here").click()
    page.get_by_role("button", name="Animals and plants").click()
    page.get_by_label("Area").select_option("corner")
    # Zoomed in on the region; the map's limits keep it from sitting dead centre.
    page.wait_for_function(
        "() => { const b = testCtx.map.bounds(); return b.contains([-450, 50]) "
        "&& b.contains([-550, 200]) && testCtx.map.centre().lng < 250; }"
    )
    page.wait_for_timeout(600)
    asked = len(counted)
    box = page.locator("#map").bounding_box()
    page.mouse.move(box["x"] + 200, box["y"] + 200)
    page.mouse.down()
    page.mouse.move(box["x"] + 400, box["y"] + 100, steps=8)
    page.mouse.up()
    page.wait_for_timeout(800)
    expect(page.get_by_label("Area")).to_have_value("corner")
    assert len(counted) == asked
    moved = centre(page)
    page.get_by_label("Area").select_option("")
    page.wait_for_timeout(600)
    assert centre(page) == pytest.approx(moved, abs=1)


def test_species_dots_read_and_leave_the_pins_on_top(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    dot = page.locator("path.species-dot").first
    expect(dot).to_have_attribute("stroke-width", "2.5")
    expect(page.locator("#map .leaflet-species-pane")).to_have_css("z-index", "590")
    svg = page.locator("#map .leaflet-species-pane svg")
    assert "drop-shadow" in svg.evaluate("(n) => getComputedStyle(n).filter")


def test_a_new_point_is_called_a_point_and_folds_its_coordinates(
    page: Page, editing: None, site: str
) -> None:
    open_next(page, site)
    edit_on(page)
    click_empty_map(page)
    form = page.locator(".panel-edit")
    expect(form.get_by_role("button", name="Add a point")).to_be_visible()
    expect(form.get_by_text("Click elsewhere on the map")).to_be_visible()
    numbers = form.locator(".edit-position")
    expect(numbers).to_be_hidden()
    form.get_by_text("Map coordinates").click()
    expect(numbers).to_have_text(re.compile(r"^-?\d+\.\d{4}, -?\d+\.\d{4}$"))
    translations = (Path(__file__).parents[1] / "web" / "i18n" / "pt-BR.json").read_text("utf-8")
    assert "marcador" not in translations.lower()


def test_map_buttons_stay_on_one_line_beside_a_sheet(page: Page, site: str) -> None:
    page.set_viewport_size({"width": 1100, "height": 700})
    page.add_init_script("localStorage.setItem('cairn:lang', 'pt-BR')")
    start(page, site)
    front(page, "ctx.focusMarker('marker:bones/femur')")
    page.wait_for_timeout(400)
    boxes = [b.bounding_box() for b in page.locator("#map-tools .btn").all()]
    area = page.locator("#map").bounding_box()
    assert len({b["y"] for b in boxes}) == 1
    assert max(b["height"] for b in boxes) < 40
    assert boxes[-1]["x"] + boxes[-1]["width"] <= area["x"] + area["width"]
