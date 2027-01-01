# ruff: noqa: INP001, D100, D103, E501, F811 (tests/ is not a package; fixtures)
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING

import pytest
import yaml
from cairn import inventory
from next_ui import frontier, open_next, page, site, sync_api

if TYPE_CHECKING:
    from playwright.sync_api import Page

expect = sync_api.expect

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
    _show(page, "Completed")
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


def _spy_ctx(page: Page) -> None:
    """Keep the ctx the front was given, as window.testCtx."""
    def serve(route) -> None:
        source = route.fetch().text()
        head = "export function mount(root, ctx) {"
        route.fulfill(content_type="text/javascript", body=source.replace(head, head + " window.testCtx = ctx;"))

    page.route("**/js/views/collection.js*", serve)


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
    page.wait_for_selector("#screen-bag :text('Your save also has items the map cannot name yet: 1')")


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


@pytest.mark.parametrize("screen", ["Collection", "Bag"])
def test_what_failed_to_load_is_said(crafted: Path, site: str, page: Page, screen: str) -> None:
    page.route("**/guides", lambda route: route.fulfill(status=500, json={}))
    page.route("**/inventory", lambda route: route.fulfill(status=500, json={}))
    _open(page, site, screen)
    root = f"#screen-{screen.lower()}"
    page.wait_for_selector(f"{root} :text-is('Recipes could not be loaded')")
    page.wait_for_selector(f"{root} :text-is('Your items could not be loaded')")
    assert "No inventory yet" not in page.locator(root).inner_text()


def test_bag_still_loading_says_nothing_about_the_save(crafted: Path, site: str, page: Page) -> None:
    held = []
    page.route("**/inventory", held.append)
    _open(page, site, "Bag")
    assert "No inventory yet" not in page.locator("#screen-bag").inner_text()


def test_bag_without_a_save_offers_the_update(crafted: Path, site: str, page: Page) -> None:
    _spy_ctx(page)
    _open(page, site, "Bag")
    page.evaluate("window.testCtx.provide('openSave', () => { window.saveOpened = true; })")
    page.click("#screen-bag button:text-is('Update save')")
    assert page.evaluate("window.saveOpened")


def test_useful_filter_with_nothing_says_which_filter_to_change(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _open(page, site, "Collection")
    _choose(page, "Crafts")
    page.get_by_role("checkbox", name="Coat").click()
    page.route("**/inventory", lambda route: route.fulfill(json={
        "imported": True, "unknown": 0, "holdings": {}, "places": {},
        "groups": [{"id": "bag", "name": "Satchel", "rows": [{"id": HARE, "name": "Antler", "qty": 1, "icon": None}]}],
    }))
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    page.click("#top nav button:text-is('Bag')")
    page.click("#screen-bag button:text-is('Useful for something missing')")
    page.wait_for_selector("#screen-bag :text-is('Nothing here is useful for something missing. Switch to All items.')")


def test_open_collection_chooses_and_shows_missing(crafted: Path, site: str, page: Page) -> None:
    _spy_ctx(page)
    _open(page, site, "Collection")
    _show(page, "All")
    page.click("#top nav button:text-is('Map')")
    page.evaluate("window.testCtx.openCollection('relics')")
    assert page.locator("#screen-collection").is_visible()
    assert page.locator("#screen-collection h2").inner_text().startswith("Relics")
    assert page.locator("#screen-collection [data-filter='missing']").get_attribute("aria-pressed") == "true"
    page.evaluate("window.testCtx.openCollection('bones')")
    assert page.locator("#screen-collection h2").inner_text().startswith("Bones")


def test_bag_group_button_keeps_focus_through_a_redraw(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    held = []
    page.route("**/guides", held.append)
    _open(page, site, "Bag")
    page.locator("#screen-bag .bag-goal:has-text('Camp')").focus()
    page.keyboard.press("Enter")
    page.evaluate("window.before = document.activeElement")
    held[0].continue_()
    page.wait_for_function("!window.before.isConnected")
    assert page.evaluate("document.activeElement.textContent").startswith("Camp")


def test_category_says_how_many_are_not_on_the_map(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Bones")
    more = page.locator("#screen-collection :text-is('1 more not on the map yet')")
    assert more.count() == 1
    _show(page, "All")
    assert more.count() == 1
    _show(page, "Completed")
    assert more.count() == 0
    _choose(page, "Relics")
    assert "not on the map yet" not in page.locator("#screen-collection").inner_text()


def test_hand_marked_delivery_redraws_the_rows(crafted: Path, site: str, page: Page) -> None:
    _serve_inventory(page, crafted)
    _spy_ctx(page)
    _open(page, site, "Collection")
    _choose(page, "Crafts")
    page.wait_for_selector("#screen-collection .col-sub:text-is('2 materials missing')")
    page.evaluate("window.row = document.querySelector('#screen-collection .col-row')")
    page.evaluate("window.testCtx.setDelivered('check:crafts/hat', 'i000000f1', 1, 1)")
    page.wait_for_function("!window.row.isConnected")


def test_see_on_the_map_keeps_the_other_categories(crafted: Path, site: str, page: Page) -> None:
    _open(page, site, "Collection")
    _choose(page, "Bones")
    page.click("#screen-collection button:text-is('See on the map')")
    before = page.evaluate("Object.values(localStorage).find((v) => v.includes('known'))")
    assert {"bones", "towns"} <= set(json.loads(before)["layers"])


def test_done_filter_agrees_in_portuguese(crafted: Path, site: str, page: Page) -> None:
    page.add_init_script("localStorage.setItem('cairn:lang', 'pt-BR')")
    open_next(page, site)
    page.click("#top nav button:text-is('Coleção')")
    assert page.locator("#screen-collection .seg button").all_inner_texts() == ["Faltam", "Feitos", "Todos"]


def test_history_explains_the_entries_without_a_date(crafted: Path, site: str, page: Page) -> None:
    for bone in ("rib", "skull"):
        data = {"item": f"marker:bones/{bone}", "done": True}
        assert page.request.put(f"{site}/api/games/frontier/modes/main/progress", data=data).ok
    _open(page, site, "Now")
    page.click("#screen-now button:text-is('See the history')")
    history = page.locator("#screen-history")
    expect(history.locator(".chart-head h3")).to_contain_text("3 of")
    expect(history).to_contain_text("1 of them has no date: it ticks itself once enough other entries are done.")


@pytest.fixture
def same_named(crafted: Path) -> Path:
    crafts = {**CRAFTS, "sections": [{**CRAFTS["sections"][0], "name": "Crafts"}]}
    path = crafted / "frontier" / "main" / "checklists" / "crafts.yaml"
    path.write_text(yaml.safe_dump(crafts))
    return crafted


def test_a_section_named_like_its_list_is_shown_once(same_named: Path, site: str, page: Page) -> None:
    data = {"item": "check:crafts/coat", "done": True}
    assert page.request.put(f"{site}/api/games/frontier/modes/main/progress", data=data).ok
    _open(page, site, "Now")
    row = page.locator('#screen-now [data-block="changed"] .entry')
    expect(row).to_contain_text("Crafts")
    assert "Crafts · Crafts" not in row.inner_text()


def test_bag_search_takes_the_english_name_in_portuguese(crafted: Path, site: str, page: Page) -> None:
    local = crafted / "frontier" / "main" / "inventory.local.json"
    data = json.loads(local.read_text())
    data["items"][PELT]["name"] = {"en": "Deer pelt", "pt-BR": "Pele de cervo perfeita \u00e0 venda"}
    local.write_text(json.dumps(data))
    _serve_inventory(page, crafted)
    page.add_init_script("localStorage.setItem('cairn:lang', 'pt-BR')")
    open_next(page, site)
    page.click("#top nav button:text-is('Mochila')")
    page.wait_for_selector("#screen-bag .bag-row")
    box = page.locator("#screen-bag .bag-search")
    for query in ("deer PELT", "a venda", "pelt deer"):
        box.fill(query)
        assert _bag(page) == ["Pele de cervo perfeita \u00e0 venda"]
    box.fill("zzz")
    assert _bag(page) == []
    expect(page.locator("#screen-bag :text-is('Nenhum item encontrado.')")).to_be_visible()
    box.fill("")
    assert len(_bag(page)) == 4
