# ruff: noqa: INP001, D100, D103, F811 (tests/ is not a package; fixtures)
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
import yaml
from next_ui import frontier, open_next, page, site, sync_api

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page

expect = sync_api.expect


def _list(mode: Path, name: str, items: list[dict]) -> None:
    data = {"name": name, "group": "Lists", "sections": [{"id": "all", "name": "All", "items": items}]}
    (mode / "checklists" / f"{name.lower()}.yaml").write_text(yaml.safe_dump(data))


@pytest.fixture
def lists(frontier: Path) -> None:
    mode = frontier / "frontier" / "main"
    _list(mode, "Wardrobe", [{"id": "hat", "name": "Hat"}])
    _list(mode, "Errands", [{"id": "one", "name": "One", "save": "mission:1"}, {"id": "two", "name": "Two"}])


def _open(page: Page, site: str, name: str) -> None:
    open_next(page, site)
    page.click("#top nav button:text-is('Collection')")
    page.click(f"#screen-collection .col-goal:has-text('{name}')")


def test_only_a_list_the_save_never_marks_says_so(lists: None, site: str, page: Page) -> None:
    _open(page, site, "Wardrobe")
    note = page.locator("#screen-collection .col-main").get_by_text("The save file doesn't mark this list")
    expect(note).to_be_visible()
    page.click("#screen-collection .col-goal:has-text('Errands')")
    expect(page.locator("#screen-collection h2")).to_contain_text("Errands")
    expect(note).to_have_count(0)
    expect(page.locator("#screen-collection .col-main")).not_to_contain_text("false")


def test_the_icon_column_is_there_only_for_rows_that_show_an_icon(lists: None, site: str, page: Page) -> None:
    # Only a done entry has an icon, so the "Missing" filter shows none.
    icon = "data:image/gif;base64,R0lGODlhAQABAAAAACw="

    def with_icon(route: object) -> None:
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "icons": {"errands/one": icon}})

    page.route("**/modes/main", with_icon)
    _open(page, site, "Errands")
    grid = page.locator("#screen-collection .col-grid")
    page.click("#screen-collection .col-row input >> nth=0")
    expect(grid.locator(".col-row")).to_have_count(1)
    expect(grid.locator(".icon")).to_have_count(0)
    page.click("#screen-collection .seg button:text-is('All')")
    expect(grid.locator("img.icon")).to_have_count(1)
    expect(grid.locator(".icon")).to_have_count(2)
