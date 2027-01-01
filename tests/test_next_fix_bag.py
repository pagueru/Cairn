# ruff: noqa: INP001, D100, D103, E501, F811 (tests/ is not a package; fixtures)
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

import pytest
from cairn import inventory
from next_ui import frontier, open_next, page, site, sync_api

if TYPE_CHECKING:
    from playwright.sync_api import Page

expect = sync_api.expect

CASH, NONE, ROPE = "0000000a", "0000000b", "0000000c"
LOCAL = {
    "groups": [{"id": "bag", "name": "Satchel"}],
    "places": {"00000001": {"id": "bag", "group": "bag"}},
    "items": {
        CASH: {"name": "Money", "money": True},
        NONE: {"empty": True},
        ROPE: {"name": "Rope", "about": "Ties things up."},
    },
}


def _open(page: Page, site: str, packs: Path, extra: tuple = ()) -> None:
    mode = packs / "frontier" / "main"
    (mode / "inventory.local.json").write_text(json.dumps(LOCAL))
    local = inventory.load(SimpleNamespace(path=mode))
    rows = [[int(i, 16), 1, qty] for i, qty in [(CASH, 106053), (NONE, 1), (ROPE, 2), *extra]]
    body = inventory.view(local, json.dumps({"saved_at": None, "rows": rows}), {})
    page.route("**/inventory", lambda route: route.fulfill(json=body))
    open_next(page, site)
    page.locator("#top nav button:text-is('Bag'), #top nav button:text-is('Mochila')").click()
    page.wait_for_selector("#screen-bag .bag-row")


@pytest.mark.parametrize(("lang", "money"), [("en", "$1,060.53"), ("pt-BR", "US$\u00a01.060,53")])
def test_money_is_in_dollars_and_empty_slots_are_gone(frontier: Path, site: str, page: Page, lang: str, money: str) -> None:
    page.add_init_script(f"localStorage.setItem('cairn:lang', '{lang}')")
    _open(page, site, frontier)
    assert page.locator("#screen-bag .bag-name").all_inner_texts() == ["Money", "Rope"]
    assert page.locator(f"#screen-bag [data-id='{CASH}'] b").inner_text() == money
    assert page.locator(f"#screen-bag [data-id='{ROPE}'] b").inner_text() == "×2"
    assert "without a known name" not in page.locator("#screen-bag").inner_text()


def test_row_shows_the_description_on_hover_and_focus(frontier: Path, site: str, page: Page) -> None:
    _open(page, site, frontier)
    tip = page.locator("#screen-bag [role=tooltip]")  # only the row with a description has one
    row = page.locator(f"#screen-bag [data-id='{ROPE}']")
    expect(tip).to_have_text("Ties things up.")
    expect(tip).to_be_hidden()
    expect(row).to_have_attribute("aria-describedby", tip.get_attribute("id"))
    row.hover()
    expect(tip).to_be_visible()
    page.mouse.move(0, 0)
    expect(tip).to_be_hidden()
    page.locator(f"#screen-bag [data-id='{CASH}']").focus()
    page.keyboard.press("Tab")
    expect(row).to_be_focused()
    expect(tip).to_be_visible()


def test_unnamed_items_are_explained(frontier: Path, site: str, page: Page) -> None:
    _open(page, site, frontier, extra=(("0000000f", 1),))
    note = "Your save also has items the map cannot name yet: 1"
    expect(page.locator("#screen-bag .bag-main > p:visible")).to_have_text(note)
