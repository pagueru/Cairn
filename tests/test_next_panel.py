# ruff: noqa: INP001 (tests/ is not a package)
"""Browser tests of the sheet in /next/."""

import json
from pathlib import Path

import pytest
from next_ui import frontier, open_next, page, site  # noqa: F401

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

ANIMALS = {
    "name": "Animals",
    "sections": [{"id": "all", "name": "All", "items": [{"id": "deer", "name": "Deer"}]}],
}
WHERE = {"checklist": "animals", "item": "deer"}


def _pelt(qty: int) -> dict:
    return {"id": "pelt", "name": "Pelt", "qty": qty, "save": "0x000000aa", "where": WHERE}


GUIDE = {
    "groups": [{"id": "kit", "title": "Kit", "items": ["map-piece", "lost-ring"], "deposit": "store"}],
    "items": {
        "map-piece": {
            "ingredients": [_pelt(3)],
            "how": "Ask around",
            "price": "$5",
            "available": "Any day",
            "sources": [{"url": "javascript:alert(1)"}, {"url": "https://a.example/x", "label": "Wiki"}],
        },
        "lost-ring": {"ingredients": [_pelt(1)]},
        "old-coin": {"owned": "0x000000bb"},
    },
}
INVENTORY = {
    "imported": True,
    "saved_at": None,
    "unknown": 0,
    "places": {"bag": "Satchel"},
    "holdings": {"000000aa": {"store": 2}, "000000bb": {"bag": 1}},
    "groups": [{"id": "g", "name": "Things", "rows": [{"id": "000000bb", "name": "Coin", "qty": 1}]}],
}
AREAS = {
    "types": [], "circle": None, "groups": [], "deposit_groups": [],
    "regions": [{"id": "r", "name": "West Flats", "spoiler": None,
                 "polygons": [[[0, 0], [0, 800], [-600, 800], [-600, 0]]]}],
}


@pytest.fixture(autouse=True)
def extras(frontier: Path) -> None:
    mode = frontier / "frontier" / "main"
    lists = mode / "checklists"
    (lists / "animals.yaml").write_text(json.dumps(ANIMALS))
    (lists / "animals.locations.json").write_text(json.dumps({"deer": [[-100, 100], [-120, 130]]}))
    (lists / "relics.guide.local.json").write_text(json.dumps(GUIDE))
    (mode / "inventory.local.json").write_text(json.dumps({"groups": [], "places": {}, "items": {}}))


def _open(page, site: str, *, guides: bool = True) -> None:
    page.route("**/modes/main/inventory", lambda r: r.fulfill(json=INVENTORY))
    page.route("**/modes/main/areas", lambda r: r.fulfill(json=AREAS))
    if not guides:
        page.route("**/modes/main/guides", lambda r: r.fulfill(status=500, json={"detail": "x"}))

    def expose(route):
        answer = route.fetch()
        body = answer.text().replace("  for (const [selector, mount] of fronts)",
                                     "  window.testCtx = ctx;\n  for (const [selector, mount] of fronts)")
        route.fulfill(response=answer, body=body)

    page.route("**/next/js/main.js", expose)
    open_next(page, site)
    page.wait_for_function(
        "guides => { const s = testCtx.store.get(); return s.inventory && s.areas && (guides ? s.guides : s.guidesError) }",
        arg=guides,
    )


def _sheet(page, kind: str, key: str, **more):
    page.evaluate("p => testCtx.openPanel(p, document.querySelector('#top nav button'))",
                  {"type": kind, "key": key, **more})
    return page.locator(".panel-sheet")


def _server(page, site: str) -> dict:
    return page.request.get(f"{site}/api/games/frontier/modes/main/progress").json()


def _until(page, done) -> None:
    for _ in range(100):
        if done():
            return
        page.wait_for_timeout(50)
    assert done()


def test_sheet_opens_and_escape_returns_the_focus(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "point", "marker:bones/rib")
    expect(sheet.locator("h2")).to_have_text("Rib")
    expect(sheet).to_contain_text("Bones · missing")
    expect(sheet).to_contain_text("Closest to here")
    page.keyboard.press("Escape")
    expect(page.locator("#panel")).to_be_hidden()
    expect(page.locator("#top nav button").first).to_be_focused()


def test_marking_keeps_the_focus_and_updates_the_server(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "point", "marker:bones/rib")
    before = page.locator("#progress").inner_text()
    sheet.get_by_role("button", name="Mark as done").click()
    expect(sheet.get_by_role("button", name="Mark as not done")).to_be_focused()
    expect(page.locator("#progress")).not_to_have_text(before)
    _until(page, lambda: "marker:bones/rib" in _server(page, site)["done"])


def test_failed_mark_rolls_back(page, site: str) -> None:
    _open(page, site)
    page.route("**/modes/main/progress", lambda r: r.abort() if r.request.method == "PUT" else r.continue_())
    sheet = _sheet(page, "point", "marker:bones/rib")
    sheet.get_by_role("button", name="Mark as done").click()
    expect(page.locator("#notice")).to_contain_text("Could not save")
    expect(sheet.get_by_role("button", name="Mark as done")).to_be_visible()


def test_pin_owned_by_a_list_marks_the_entry(page, site: str) -> None:
    _open(page, site)
    _sheet(page, "point", "marker:relics/old-coin").get_by_role("button", name="Mark as done").click()
    _until(page, lambda: "check:relics/old-coin" in _server(page, site)["done"])


def test_sections_in_order_and_unsafe_links_left_out(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    expect(sheet.locator("h3")).to_have_text(
        ["Materials", "How to get it", "When", "Price", "Links", "Your note"])
    assert sheet.locator("a").evaluate_all("links => links.map(a => a.href)") == ["https://a.example/x"]


def test_ingredients_say_what_you_have_and_the_group_sum(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    row = sheet.locator('[data-ingredient="pelt"]')
    expect(row).to_contain_text("You have 2 · need 3 · From your save: 2")
    expect(sheet.locator(".sheet-group")).to_contain_text("Still needed · Kit")
    expect(sheet.locator(".sheet-group")).to_contain_text("×2")
    expect(sheet.locator(".sheet-group")).to_contain_text("This is the next one to do.")
    page.evaluate("testCtx.provide('showSpecies', key => { window.species = key })")
    row.get_by_role("button", name="Show on the map").click()
    assert page.evaluate("window.species") == "animals/deer"
    ring = _sheet(page, "entry", "check:relics/lost-ring")
    ring.locator(".sheet-group").get_by_role("button", name="Map piece").click()
    expect(ring.locator("h2")).to_have_text("Map piece")


def test_delivered_count_is_saved_and_keeps_the_focus(page, site: str) -> None:
    _open(page, site)
    field = _sheet(page, "entry", "check:relics/map-piece").get_by_role("spinbutton")
    field.fill("3")
    field.press("Enter")
    _until(page, lambda: _server(page, site)["delivered"] == {"check:relics/map-piece": {"pelt": 3}})
    expect(field).to_have_value("3")
    expect(field).to_be_focused()


def test_owned_item_says_so(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/old-coin")
    expect(sheet).to_contain_text("You already have it.")
    expect(sheet.locator(".sheet-have")).to_contain_text("Satchel")


def test_note_is_saved_edited_and_removed(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    sheet.get_by_role("button", name="Add a note").click()
    sheet.get_by_role("textbox", name="Your note").fill("night <b>only</b>")
    page.evaluate("testCtx.store.set({ sources: {} })")
    expect(sheet.get_by_role("textbox")).to_have_value("night <b>only</b>")
    sheet.get_by_role("button", name="Save").click()
    expect(sheet.locator(".sheet-note p")).to_have_text("night <b>only</b>")
    sheet.get_by_role("button", name="Edit note").click()
    sheet.get_by_role("textbox").fill("dawn")
    sheet.get_by_role("textbox").press("Control+Enter")
    expect(sheet.locator(".sheet-note p")).to_have_text("dawn")
    sheet.get_by_role("button", name="Remove note").click()
    expect(sheet.get_by_role("button", name="Add a note")).to_be_visible()


def test_spot_details_and_common_regions(page, site: str) -> None:
    _open(page, site)
    hit = {"kind": "area", "point": [-100, 100, 6, 18], "group": {"name": "Summer"},
           "layer": {"areasLabel": "Snakes", "areasSource": "example.org", "note": "Shy"}}
    sheet = _sheet(page, "entry", "check:animals/deer", point=hit)
    for text in ("Summer", "Hours: 6h–18h", "Snakes in general", "Source: example.org", "Shy",
                 "Most common in West Flats."):
        expect(sheet.locator(".sheet-where")).to_contain_text(text)
    expect(sheet.locator(".sheet-uses")).to_contain_text("Map piece")


def test_sheet_survives_a_missing_guides_answer(page, site: str) -> None:
    _open(page, site, guides=False)
    sheet = _sheet(page, "entry", "check:animals/deer")
    expect(sheet.locator("h2")).to_have_text("Deer")
    expect(sheet.get_by_role("button", name="Mark as done")).to_be_visible()


def test_other_panels_leave_the_sheet_hidden(page, site: str) -> None:
    _open(page, site)
    _sheet(page, "point", "marker:bones/rib")
    sheet = _sheet(page, "list", "x", category="bones")
    expect(sheet).to_be_hidden()
    expect(page.locator("#panel")).to_be_visible()
