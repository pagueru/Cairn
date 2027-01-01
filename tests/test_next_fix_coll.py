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
