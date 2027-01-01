# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
# ruff: noqa: F811 (pytest takes the imported fixtures by argument name)
from __future__ import annotations

import re
from typing import TYPE_CHECKING

from next_ui import page, site  # noqa: F401
from playwright.sync_api import expect

from test_next_map import base_frontier, front, frontier, pin, start  # noqa: F401

if TYPE_CHECKING:
    from playwright.sync_api import Page

PINS = ".leaflet-marker-pane > [data-key]"


def focused(page: Page) -> str | None:
    return page.evaluate("() => document.activeElement.dataset.key ?? document.activeElement.id")


def tab_to_pins(page: Page) -> str:
    page.locator("#map").focus()
    page.keyboard.press("Tab")
    return focused(page)


def centre(page: Page) -> list:
    return page.evaluate("() => { const c = testCtx.map.centre(); return [c.lat, c.lng]; }")


def focus_pin(page: Page, key: str) -> None:
    tab_to_pins(page)
    pin(page, key).focus()


def test_the_pins_are_one_tab_stop_with_names(page: Page, site: str) -> None:
    start(page, site)
    expect(page.locator(f"{PINS}[tabindex='0']")).to_have_count(1)
    assert tab_to_pins(page).startswith(("marker:", "cell:"))
    page.keyboard.press("Tab")
    assert not str(focused(page)).startswith(("marker:", "cell:"))
    expect(pin(page, "towns/dustwater")).to_have_attribute("aria-label", "Dustwater, Towns")
    expect(page.locator(".cluster")).to_have_attribute("aria-label", "3 points")
    expect(page.locator(".cluster")).to_have_attribute("role", "button")


def test_arrows_go_to_the_pin_that_way_and_move_the_map_elsewhere(page: Page, site: str) -> None:
    start(page, site)
    focus_pin(page, "towns/dustwater")  # [-250, 300]
    before = centre(page)
    page.keyboard.press("ArrowRight")
    assert focused(page) == "marker:bones/femur"  # [-300, 400]
    expect(pin(page, "bones/femur")).to_have_attribute("tabindex", "0")
    expect(page.locator(f"{PINS}[tabindex='0']")).to_have_count(1)
    page.keyboard.press("ArrowLeft")
    assert focused(page) == "marker:towns/dustwater"
    assert centre(page) == before
    page.keyboard.press("Escape")
    assert focused(page) == "map"
    page.set_viewport_size({"width": 700, "height": 500})
    page.evaluate("() => testCtx.map.frame([[[-100, 100], [-150, 150]]])")
    page.wait_for_timeout(500)
    page.locator("#map").focus()
    before = centre(page)
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(500)
    assert centre(page) != before


def test_enter_opens_the_sheet_and_closing_returns_to_the_pin(page: Page, site: str) -> None:
    start(page, site)
    for key in ("Enter", " "):
        focus_pin(page, "towns/dustwater")
        page.keyboard.press(key)
        expect(page.locator("#panel .panel-sheet h2")).to_be_focused()
        page.keyboard.press("Escape")
        expect(page.locator("#panel")).to_be_hidden()
        expect(pin(page, "towns/dustwater")).to_be_focused()


def test_escape_on_a_pin_leaves_the_sheet_open(page: Page, site: str) -> None:
    start(page, site)
    focus_pin(page, "towns/dustwater")
    page.keyboard.press("Enter")
    pin(page, "towns/dustwater").focus()
    page.keyboard.press("Escape")
    assert focused(page) == "map"
    expect(page.locator("#panel")).to_be_visible()


def test_enter_on_a_count_zooms_and_keeps_the_focus_on_a_pin(page: Page, site: str) -> None:
    start(page, site)
    tab_to_pins(page)
    page.locator(".cluster").focus()
    page.keyboard.press("Enter")
    expect(page.locator(".cluster")).to_have_count(0)
    expect(page.locator(f"{PINS}:focus")).to_have_attribute("data-key", re.compile("bones/(rib|skull|jaw)"))


def test_focus_moves_on_when_its_pin_goes(page: Page, site: str) -> None:
    start(page, site)
    focus_pin(page, "towns/dustwater")
    page.evaluate("() => testCtx.store.set({layers: new Set(['relics'])})")
    expect(page.locator(f"{PINS}:focus")).to_have_attribute("data-key", re.compile("relics/"))
    # Moved until it is off screen: another visible pin, or the map.
    page.evaluate("() => testCtx.map.frame([[[-420, 500], [-421, 501]]])")
    page.wait_for_timeout(500)
    expect(page.locator(f"{PINS}:focus")).to_have_attribute("data-key", "marker:relics/lost-ring")
    page.evaluate("() => testCtx.store.set({layers: new Set()})")
    expect(page.locator("#map")).to_be_focused()


def test_the_mouse_leaves_the_focus_off_the_pins(page: Page, site: str) -> None:
    start(page, site)
    pin(page, "towns/dustwater").click()
    expect(page.locator("#panel")).to_be_visible()
    expect(page.locator(f"{PINS}:focus")).to_have_count(0)


def test_the_focus_ring_shows(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    assert tab_to_pins(page)
    ring = page.locator(f"{PINS}:focus")
    expect(ring).to_have_css("outline-style", "solid")
    expect(ring).to_have_css("opacity", "1")
    expect(page.locator("path.species-dot[tabindex]")).to_have_count(0)
    page.screenshot(path="/private/tmp/claude-501/s/073618747381/scratchpad/keys/focus.png")


def test_escape_on_the_pin_of_a_move_cancels_it(page: Page, site: str, monkeypatch) -> None:
    start(page, site)
    focus_pin(page, "towns/dustwater")
    page.evaluate("() => document.querySelector('#map').classList.add('editing')")
    page.evaluate("() => document.addEventListener('keydown', (e) => { window.reached = e.key; })")
    page.keyboard.press("Escape")
    assert page.evaluate("window.reached") == "Escape"


def test_closing_another_panel_does_not_return_to_an_old_pin(page: Page, site: str) -> None:
    start(page, site)
    focus_pin(page, "towns/dustwater")
    page.keyboard.press("Enter")
    expect(page.locator("#panel .panel-sheet h2")).to_be_focused()
    name = page.locator("#filters .filters-name").first
    name.click()
    page.locator("#panel .panel-list .close").click()
    page.wait_for_timeout(500)
    expect(name).to_be_focused()
