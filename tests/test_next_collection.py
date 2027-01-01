# ruff: noqa: INP001, D100, D103, E501, F811 (tests/ is not a package; fixtures)
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

import pytest
import yaml
from cairn import inventory
from next_ui import frontier, open_next, page, site

if TYPE_CHECKING:
    from playwright.sync_api import Page

PELT, HARE, OWNED, SPARE, JUNK = "0000000a", "0000000b", "0000000c", "0000000d", "0000000e"

CRAFTS = {
    "name": "Crafts",
    "group": "Workshop",
    "sections": [{"id": "all", "name": "All crafts", "items": [
        {"id": "coat", "name": "Coat"},
        {"id": "hat", "name": "Hat"},
        {"id": "belt", "name": "Belt"},
        {"id": "hoard", "name": "Two bones", "needs": {"of": "category:bones", "count": 2}},
        {"id": "late", "name": "Late craft", "spoiler": "c2"},
        {"id": "quiet", "name": "Quiet craft", "secret": True},
    ]}],
}


def _need(save: str) -> dict:
    return {"id": f"i{save}", "name": save, "save": f"0x{save}", "qty": 1}


GUIDE = {
    "groups": [{"id": "kit", "title": "Kit", "items": ["coat", "hat", "belt"]}],
    "items": {
        "coat": {"ingredients": [_need(PELT)]},
        "hat": {"ingredients": [_need("000000f1"), _need("000000f2")]},
        "belt": {"owned": f"0x{OWNED}", "ingredients": [_need("000000f1")]},
    },
}

LOCAL = {
    "groups": [{"id": "bag", "name": "Satchel"}, {"id": "camp", "name": "Camp"}],
    "places": {"00000001": {"id": "bag", "group": "bag"}, "00000002": {"id": "camp", "group": "camp"}},
    "items": {
        PELT: {"name": "Pelt", "uses": [{"name": "Coat", "entry": "crafts/coat"}]},
        HARE: {"name": "Antler"},
        OWNED: {"name": "Belt piece"},
        SPARE: {"name": "Feather", "uses": [{"name": "Charm", "by": "Fence"}]},
    },
}


@pytest.fixture
def crafted(frontier: Path) -> Path:
    mode = frontier / "frontier" / "main"
    (mode / "checklists" / "crafts.yaml").write_text(yaml.safe_dump(CRAFTS))
    (mode / "checklists" / "crafts.guide.local.json").write_text(json.dumps(GUIDE))
    (mode / "inventory.local.json").write_text(json.dumps(LOCAL))
    return frontier


def _serve_inventory(page: Page, packs: Path) -> None:
    """The /inventory answer the server would give after importing a save with these rows."""
    local = inventory.load(SimpleNamespace(path=packs / "frontier" / "main"))
    rows = [[int(i, 16), place, qty] for i, place, qty in
            [(PELT, 1, 2), (HARE, 1, 1), (OWNED, 2, 1), (SPARE, 2, 3), (JUNK, 2, 1)]]
    body = inventory.view(local, json.dumps({"saved_at": None, "rows": rows}), {})
    page.route("**/inventory", lambda route: route.fulfill(json=body))


def _open(page: Page, site: str, screen: str) -> None:
    open_next(page, site)
    page.click(f"#top nav button:text-is('{screen}')")


def _names(page: Page) -> list[str]:
    return page.locator("#screen-collection .col-name").all_inner_texts()


def _choose(page: Page, name: str) -> None:
    page.click(f"#screen-collection .col-goal:has-text('{name}')")


def _show(page: Page, label: str) -> None:
    page.click(f"#screen-collection .seg button:text-is('{label}')")


def test_collection_draws_one_list(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    goals = page.locator("#screen-collection .col-goal > span:first-child").all_inner_texts()
    assert sorted(goals) == ["Bones", "Crafts", "Relics"]  # the owned category appears once
    _choose(page, "Relics")
    assert _names(page) == ["Old coin", "Lost ring", "Map piece"]
    page.get_by_role("checkbox", name="Old coin").click()
    page.wait_for_function("!document.querySelector('#screen-collection').textContent.includes('Old coin')")
    _show(page, "Done")
    assert _names(page) == ["Old coin"]
    _show(page, "All")
    assert _names(page) == ["Old coin", "Lost ring", "Map piece"]
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    assert page.locator("#screen-collection h2").inner_text().startswith("Relics")


def test_tick_in_the_row_keeps_focus(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Relics")
    page.get_by_role("checkbox", name="Old coin").focus()
    page.keyboard.press("Space")
    assert page.evaluate("document.activeElement.getAttribute('aria-label')") == "Lost ring"
    assert "Old coin" not in _names(page)


def test_row_opens_the_sheet_and_category_shows_on_the_map(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Bones")
    assert "Femur" in _names(page)
    assert page.locator("#screen-collection button button").count() == 0
    assert page.locator("#screen-collection .col-row img").count() == 0
    page.click("#screen-collection button:text-is('See on the map')")
    assert page.locator("#screen-map").is_visible()
    assert "bones" in page.evaluate("JSON.stringify(localStorage)")


def test_closed_section_can_be_revealed(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Relics")
    closed = page.locator("#screen-collection .col-closed")
    assert "Chapter 2 · 1 item hidden" in closed.inner_text()
    assert "Secret relic" not in page.content()
    page.on("dialog", lambda dialog: dialog.accept())
    closed.get_by_role("button", name="Reveal").click()
    page.wait_for_selector("#screen-collection .col-name:text-is('Secret relic')")
    _choose(page, "Crafts")
    assert "Late craft" in _names(page)


def test_hidden_and_secret_entries(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Crafts")
    text = page.locator("#screen-collection").inner_text()
    assert "Hidden until Chapter 2" in text
    assert "Hidden achievement" in text
    assert "Quiet craft" not in page.content()


def test_met_need_is_locked(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Crafts")
    row = page.locator("#screen-collection .col-row", has_text="Two bones")
    assert "0 of 2" in row.inner_text()
    _choose(page, "Bones")
    page.get_by_role("checkbox", name="Rib").click()
    page.get_by_role("checkbox", name="Skull").click()
    _choose(page, "Crafts")
    _show(page, "All")
    page.wait_for_function("document.querySelector('[aria-label=\"Two bones\"]').disabled")
    assert "2 of 2" in row.inner_text()


def test_recipe_rows_say_how_many_are_missing(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _open(page, site, "Collection")
    _choose(page, "Crafts")
    for name, line in [("Coat", "You have everything"), ("Hat", "2 materials missing"), ("Belt", "You have it")]:
        page.wait_for_selector(f"#screen-collection .col-row:has-text('{name}') .col-sub:text-is('{line}')")


def _bag(page: Page) -> list[str]:
    return page.locator("#screen-bag .bag-row:visible .bag-name").all_inner_texts()


def test_bag_opens_with_everything_and_filters_by_group(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _open(page, site, "Bag")
    page.wait_for_selector("#screen-bag .bag-row")
    assert _bag(page) == ["Antler", "Pelt", "Belt piece", "Feather"]
    assert page.locator("#screen-bag .bag-goal[aria-current='true']").inner_text().split() == ["Everything", "4"]
    page.click("#screen-bag .bag-goal:has-text('Camp')")
    assert _bag(page) == ["Belt piece", "Feather"]
    assert page.locator("#screen-bag h2").inner_text() == "Camp"


def test_useful_filter_applies_to_everything(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _open(page, site, "Bag")
    page.click("#screen-bag button:text-is('Useful for something missing')")
    assert _bag(page) == ["Pelt", "Feather"]
    assert page.locator("#screen-bag .bag-goal:has-text('Satchel')").inner_text().split() == ["Satchel", "1"]
    # Ticking the only thing it makes takes the row out when the screen comes back.
    page.click("#top nav button:text-is('Collection')")
    _choose(page, "Crafts")
    page.get_by_role("checkbox", name="Coat").click()
    page.click("#top nav button:text-is('Bag')")
    assert _bag(page) == ["Feather"]


def test_unknown_items_are_counted(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _open(page, site, "Bag")
    page.wait_for_selector("#screen-bag :text('Items without a known name: 1')")


def test_bag_without_a_save_explains(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Bag")
    page.wait_for_selector("#screen-bag :text('No inventory yet: update your save in Settings.')")


def test_light_theme_puts_the_white_drawings_on_dark(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    page.add_init_script("localStorage.setItem('cairn:theme', 'light')")
    _open(page, site, "Bag")
    page.wait_for_selector("#screen-bag .bag-row")
    background = page.evaluate("""() => {
      const img = Object.assign(document.createElement('img'), { className: 'icon' });
      document.querySelector('#screen-bag .bag-row').append(img);
      return getComputedStyle(img).backgroundColor;
    }""")
    assert background == "rgb(43, 39, 37)"
