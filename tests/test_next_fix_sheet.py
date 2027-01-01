# ruff: noqa: INP001, F811 (tests/ is not a package; fixtures are imported)
"""Browser tests of the final fixes to the sheet, search, area and map in /next/."""

import json
from pathlib import Path

import pytest
from next_ui import frontier, page, site  # noqa: F401
from test_next_panel import INVENTORY, _open, _server, _sheet, _until, extras  # noqa: F401



@pytest.fixture(autouse=True)
def pinned_deer(extras, frontier: Path) -> None:
    animals = frontier / "frontier" / "main" / "checklists" / "animals.yaml"
    data = json.loads(animals.read_text())
    data["sections"][0]["items"].append({"id": "bear", "name": "Bear", "implies": ["marker:bones/rib"]})  # no hunting spots
    animals.write_text(json.dumps(data))


sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect


def _choose(page, text: str) -> None:
    page.locator("#search").fill(text)
    page.locator("#search").press("Enter")


def test_search_moves_the_focus_to_the_sheet_and_escape_returns_it(page, site: str) -> None:
    _open(page, site)
    _choose(page, "lost ring")
    title = page.locator(".panel-sheet h2")
    expect(title).to_be_focused()
    expect(page.locator("#search")).to_have_value("")
    page.keyboard.press("Escape")
    expect(page.locator("#panel")).to_be_hidden()
    expect(page.locator("#search")).to_be_focused()


def test_a_group_without_deposit_starts_folded(page, site: str) -> None:
    def drop_deposit(route) -> None:
        answer = route.fetch().json()
        del answer["groups"][0]["deposit"]
        route.fulfill(json=answer)

    page.route("**/modes/main/guides", drop_deposit)
    _open(page, site)
    group = _sheet(page, "entry", "check:relics/map-piece").locator(".sheet-group")
    expect(group).not_to_have_attribute("open", "")
    expect(group.locator("summary").first).to_have_text("Still needed · Kit · materials: 1")


def test_a_deposit_group_starts_open(page, site: str) -> None:
    _open(page, site)
    group = _sheet(page, "entry", "check:relics/map-piece").locator(".sheet-group")
    expect(group).to_have_attribute("open", "")


def test_a_typed_note_is_not_dropped_silently(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    sheet.get_by_role("button", name="Add a note").click()
    sheet.get_by_role("textbox", name="Your note").fill("keep me")
    asked = []

    def refuse(dialog) -> None:
        asked.append(dialog.message)
        dialog.dismiss()

    page.once("dialog", refuse)
    _sheet(page, "entry", "check:relics/lost-ring")
    assert asked == ["Discard what you typed?"]
    expect(sheet.locator("h2")).to_have_text("Map piece")
    expect(sheet.get_by_role("textbox", name="Your note")).to_have_value("keep me")
    page.once("dialog", lambda d: d.accept())
    _sheet(page, "entry", "check:relics/lost-ring")
    expect(sheet.locator("h2")).to_have_text("Lost ring")


def test_art_has_a_dark_ground_on_a_light_theme(page, site: str) -> None:
    _open(page, site)
    colour = page.evaluate("""() => {
      document.documentElement.style.colorScheme = 'light';
      const img = Object.assign(document.createElement('img'), { className: 'sheet-art' });
      document.querySelector('.panel-sheet').append(img);
      return getComputedStyle(img).backgroundColor;
    }""")
    assert colour == "rgb(43, 39, 37)"


def test_a_recipe_says_what_is_counted(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    expect(sheet.locator('[data-ingredient="pelt"] label')).to_have_text("Delivered:of 3")
    expect(sheet.locator(".sheet-members summary")).to_have_text("Kit · pieces: 2")


def test_an_animal_says_each_quantity_once(page, site: str) -> None:
    def hunted(route) -> None:
        where = {"checklist": "animals", "item": "deer"}
        rows = [{"id": "000000cc", "name": "Hide", "qty": 10, "where": where},
                {"id": "000000dd", "name": "Antler", "qty": 5, "where": where}]
        route.fulfill(json={**INVENTORY, "groups": [{"id": "g", "name": "Things", "rows": rows}],
                            "holdings": {"000000cc": {"store": 10}, "000000dd": {"bag": 2, "store": 3}}})

    _open(page, site)
    page.route("**/modes/main/inventory", hunted)
    page.reload()
    page.wait_for_function("() => window.testCtx?.store.get().inventory?.holdings['000000cc']")
    have = _sheet(page, "entry", "check:animals/deer").locator(".sheet-have li")
    expect(have.filter(has_text="Hide")).to_have_text("HideTrapper10")
    expect(have.filter(has_text="Antler")).to_have_text("AntlerSatchel: 2 · Trapper: 35")


def test_one_place_is_said_once_under_a_material(page, site: str) -> None:
    _open(page, site)
    row = _sheet(page, "entry", "check:relics/map-piece").locator('[data-ingredient="pelt"]')
    expect(row.locator("div > .muted").last).to_have_text("Trapper")


def test_a_creature_listed_and_pinned_is_one_search_result(page, site: str) -> None:
    _open(page, site)
    page.locator("#search").fill("rib")
    options = page.locator("#search-results [role=option]")
    expect(options).to_have_count(1)
    expect(options.locator(".search-name > span").first).to_have_text("Bear")
    page.locator("#search").press("Enter")
    sheet = page.locator(".panel-sheet")
    expect(sheet.locator("h2")).to_have_text("Bear")
    page.evaluate("testCtx.provide('focusMarker', key => { window.pin = key })")
    sheet.get_by_role("button", name="Show on the map").click()
    assert page.evaluate("window.pin") == "marker:bones/rib"
    _sheet(page, "point", "marker:bones/rib")  # the pin keeps its own sheet and mark
    sheet.get_by_role("button", name="Mark as done").click()
    _until(page, lambda: _server(page, site)["done"] == ["marker:bones/rib"])


def test_an_entry_carries_what_its_pin_says(page, site: str) -> None:
    def noted(route) -> None:
        answer = route.fetch().json()
        pin = next(m for m in answer["markers"] if m["key"] == "marker:bones/rib")
        pin.update(notes="Known as Old Rib", links=["https://a.example/rib"])
        route.fulfill(json=answer)

    page.route("**/modes/main", noted)
    _open(page, site)
    sheet = _sheet(page, "entry", "check:animals/bear")
    expect(sheet.locator(".sheet-about")).to_contain_text("Known as Old Rib")
    expect(sheet.locator(".sheet-links a")).to_have_attribute("href", "https://a.example/rib")


def test_money_is_shown_in_dollars(page, site: str) -> None:
    def cash(route) -> None:
        rows = [{"id": "000000ee", "name": "Cash", "qty": 12345, "money": True}]
        route.fulfill(json={**INVENTORY, "groups": [{"id": "g", "name": "Things", "rows": rows}],
                            "holdings": {"000000ee": {"bag": 12345}}})

    _open(page, site)
    page.route("**/modes/main/inventory", cash)
    page.reload()
    page.wait_for_function("() => window.testCtx?.store.get().inventory?.holdings['000000ee']")
    page.locator("#search").fill("cash")
    expect(page.locator("#search-results [role=option]")).to_contain_text("you have $123.45")
    page.locator("#search").press("Enter")
    expect(page.locator(".sheet-have li")).to_have_text("Satchel$123.45")
