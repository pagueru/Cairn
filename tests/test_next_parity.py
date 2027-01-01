# ruff: noqa: INP001 (tests/ is not a package)
"""Browser tests of what /next/ took over from the old page."""

import json
from pathlib import Path

import pytest
from next_ui import frontier, open_next, page, site  # noqa: F401

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect


def _point(page, site: str) -> dict:
    return page.request.get(f"{site}/api/games/frontier/modes/main").json()["markers"][0]


def _sheet(page, site: str) -> "sync_api.Locator":
    """The sheet of the first point, opened from its row in the search."""
    page.fill("#search", _point(page, site)["name"])
    page.locator("#search-results [role=option]").first.click()
    return page.locator(".panel-sheet")


def test_pins_use_the_packs_category_picture(page, site: str, frontier: Path) -> None:
    game = frontier / "frontier"
    (game / "assets" / "bone.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
    (game / "main" / "icons.local.json").write_text(json.dumps({"category/bones": "bone.svg"}))
    open_next(page, site)
    expect(page.locator(".filters-pin image[href*='bone.svg']")).to_have_count(1)


def test_every_filter_can_be_switched_at_once(page, site: str) -> None:
    open_next(page, site)
    switches = page.locator("#filters .filters-switch")
    on = page.locator("#filters .filters-switch[aria-checked=true]")
    page.get_by_role("button", name="Show none", exact=True).click()
    expect(on).to_have_count(0)
    page.get_by_role("button", name="Show all", exact=True).click()
    expect(on).to_have_count(switches.count())


def test_the_closest_points_say_which_way(page, site: str) -> None:
    open_next(page, site)
    near = _sheet(page, site).locator("div:has(> h4:text-is('Closest to here')) li").first
    expect(near).to_have_text(__import__("re").compile(r"(N|NE|E|SE|S|SW|W|NW|here)\s*$"))


@pytest.fixture
def editing(monkeypatch) -> None:
    monkeypatch.setenv("CAIRN_EDITING", "1")


def test_refusing_to_drop_a_note_does_not_start_a_move(editing: None, page, site: str) -> None:
    open_next(page, site)
    page.get_by_role("button", name="Settings", exact=True).click()
    page.get_by_role("switch", name="Edit points", include_hidden=True).click()
    page.keyboard.press("Escape")
    page.locator(".pin[data-key^='marker:']").first.click()
    sheet = page.locator(".panel-sheet")
    sheet.get_by_role("button", name="Add a note").click()
    sheet.get_by_role("textbox", name="Your note").fill("keep me")
    page.once("dialog", lambda dialog: dialog.dismiss())
    sheet.get_by_role("button", name="Move", exact=True).click()
    expect(sheet.get_by_role("textbox", name="Your note")).to_have_value("keep me")
    expect(page.locator(".edit-banner")).not_to_contain_text("Cancel")
    expect(page.locator(".edit-banner")).to_contain_text("click the map to add a point")
