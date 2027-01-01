# ruff: noqa: INP001 (tests/ is not a package)
"""Browser tests of the sheet in /next/."""

import json
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from cairn.app import create_app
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
            "missable": "Gone after the raid",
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
    "places": {"bag": "Satchel", "store": "Trapper"},
    "holdings": {"000000aa": {"store": 2}, "000000bb": {"bag": 1}},
    "groups": [{"id": "g", "name": "Things", "rows": [
        {"id": "000000bb", "name": "Coin", "qty": 1,
         "uses": [{"name": "Lost ring", "qty": 1, "set": "Winter", "entry": "relics/lost-ring"}]},
    ]}],
}
AREAS = {
    "types": [], "circle": None, "groups": [], "deposit_groups": [],
    "regions": [{"id": "r", "name": "West Flats", "spoiler": None,
                 "polygons": [[[0, 0], [0, 800], [-600, 800], [-600, 0]]]}],
}


@pytest.fixture(autouse=True)
def extras(frontier: Path) -> None:
    mode = frontier / "frontier" / "main"
    pins = mode / "markers" / "relics.yaml"
    relics = yaml.safe_load(pins.read_text())
    relics[0]["notes"] = "Approximate spot"
    pins.write_text(yaml.safe_dump(relics))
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

    page.route("**/next/js/main.js*", expose)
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


def test_point_sheet_shows_the_category_description(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "point", "marker:bones/rib")
    expect(sheet).to_contain_text("Old bones in the dust.")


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
    row.get_by_role("button", name="Where to find: Deer").click()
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


def test_note_buttons_keep_the_focus(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    add = sheet.get_by_role("button", name="Add a note")
    edit = sheet.get_by_role("button", name="Edit note")
    box = sheet.get_by_role("textbox")
    add.click()
    expect(box).to_be_focused()
    sheet.get_by_role("button", name="Cancel").click()
    expect(add).to_be_focused()
    add.click()
    box.press("Escape")
    expect(add).to_be_focused()
    add.click()
    box.fill("a")
    sheet.get_by_role("button", name="Save").click()
    expect(edit).to_be_focused()
    edit.click()
    box.press("Control+Enter")
    expect(edit).to_be_focused()
    sheet.get_by_role("button", name="Remove note").click()
    expect(add).to_be_focused()
    add.click()
    page.locator("#top nav button").first.focus()
    page.evaluate("testCtx.store.set({ sources: {} })")
    expect(page.locator("#top nav button").first).to_be_focused()


def test_a_link_to_another_sheet_focuses_its_close_button(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/lost-ring")
    sheet.locator(".sheet-group").get_by_role("button", name="Map piece").click()
    expect(sheet.locator("h2")).to_have_text("Map piece")
    expect(sheet.get_by_role("button", name="Close")).to_be_focused()
    page.keyboard.press("Escape")
    expect(page.locator("#top nav button").first).to_be_focused()


def test_delivered_count_stays_in_range_and_rolls_back(page, site: str) -> None:
    _open(page, site)
    field = _sheet(page, "entry", "check:relics/map-piece").get_by_role("spinbutton")
    for _ in range(2):
        field.fill("9")
        field.press("Enter")
        expect(field).to_have_value("3")
    _until(page, lambda: _server(page, site)["delivered"] == {"check:relics/map-piece": {"pelt": 3}})
    field.fill("0")
    field.press("Enter")
    expect(field).to_have_value("2")
    _until(page, lambda: _server(page, site)["delivered"] == {})  # the two the save shows are not a mark by hand
    page.route("**/modes/main/settings", lambda r: r.abort())
    field.fill("3")
    field.press("Enter")
    expect(page.locator("#notice")).to_contain_text("Could not save")
    expect(field).to_have_value("2")


def test_no_status_for_what_cannot_be_marked(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "point", "marker:shops/general-store")
    expect(sheet.locator("header p")).to_have_text("Shops")


def test_entry_sheet_shows_its_pin_notes_once(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/old-coin")
    expect(sheet.locator(".sheet-about p", has_text="Approximate spot")).to_have_count(1)


def test_group_lists_its_members(page, site: str) -> None:
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    members = sheet.locator(".sheet-members")
    expect(members).to_have_attribute("open", "")
    expect(members.locator("li")).to_have_count(2)
    expect(members.locator("li").nth(0)).to_contain_text("Map piece")
    expect(members.locator("li").nth(1)).to_contain_text("Pelt ×1")
    members.locator("summary").click()
    page.evaluate("testCtx.store.set({ sources: {} })")
    page.evaluate("testCtx.setDelivered('check:relics/map-piece', 'pelt', 3, 3)")
    expect(sheet.get_by_role("spinbutton")).to_have_value("3")
    expect(members).not_to_have_attribute("open", "")
    members.locator("summary").click()
    members.get_by_role("button", name="Lost ring").click()
    expect(sheet.locator("h2")).to_have_text("Lost ring")


def test_when_tells_the_two_notices_apart(page, site: str) -> None:
    _open(page, site)
    when = _sheet(page, "entry", "check:relics/map-piece").locator(".sheet-when")
    expect(when.locator("h4")).to_have_text(["Available", "Can be missed"])
    expect(when.locator(".sheet-warning")).to_have_text("Gone after the raid")


def test_places_sets_and_done_uses(page, site: str) -> None:
    _open(page, site)
    row = _sheet(page, "entry", "check:relics/map-piece").locator('[data-ingredient="pelt"]')
    expect(row).to_contain_text("Trapper: 2")
    sheet = _sheet(page, "entry", "check:relics/old-coin")
    expect(sheet.locator(".sheet-uses")).to_contain_text("Winter")
    page.evaluate("testCtx.markDone('check:relics/lost-ring', true)")
    done = sheet.locator(".sheet-uses details")
    expect(done.locator("summary")).to_have_text("1 already done.")
    expect(done).not_to_have_attribute("open", "")
    done.locator("summary").click()
    expect(done).to_contain_text("Lost ring")


def test_recipe_source_and_tools_slot(page, site: str) -> None:
    _open(page, site)
    page.evaluate("""() => {
        const guides = structuredClone(testCtx.store.get().guides);
        guides.items["relics/map-piece"].source = "Field notes";
        testCtx.store.set({ guides });
    }""")
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    expect(sheet.locator(".sheet-links")).to_contain_text("Source: Field notes")
    tools = sheet.locator("header + div.sheet-tools")
    tools.evaluate("node => node.append(Object.assign(document.createElement('button'), { textContent: 'Edit' }))")
    sheet.get_by_role("button", name="Mark as done").click()
    expect(sheet.get_by_role("button", name="Mark as not done")).to_be_visible()
    expect(tools).to_have_text("Edit")


def test_deliveries_are_merged_by_the_server(tmp_path: Path, frontier: Path) -> None:
    client = TestClient(create_app(frontier, tmp_path / "merge.db"))
    base = "/api/games/frontier/modes/main"
    piece, ring = "check:relics/map-piece", "check:relics/lost-ring"

    def send(patch: dict) -> dict:
        answer = client.put(f"{base}/settings", json={"deliver": patch})
        assert answer.status_code == 200, answer.text
        return answer.json()["delivered"]

    send({piece: {"pelt": 2}})
    assert send({ring: {"pelt": 1}}) == {piece: {"pelt": 2}, ring: {"pelt": 1}}
    assert send({piece: {"pelt": 3}}) == {piece: {"pelt": 3}, ring: {"pelt": 1}}
    assert send({piece: {"pelt": 0}}) == {ring: {"pelt": 1}}
    assert client.put(f"{base}/settings", json={"deliver": {piece: {"pelt": 4}}}).status_code == 400
    assert client.get(f"{base}/progress").json()["delivered"] == {ring: {"pelt": 1}}
    assert send({ring: {"pelt": 0}}) == {}


def test_two_tabs_keep_each_others_deliveries(page, site: str, monkeypatch) -> None:
    monkeypatch.setitem(INVENTORY, "holdings", {})  # nothing the save already shows as delivered
    other = page.context.new_page()
    fields = []
    for tab, item in ((page, "map-piece"), (other, "lost-ring")):
        _open(tab, site)
        fields.append(_sheet(tab, "entry", f"check:relics/{item}").get_by_role("spinbutton" if item == "map-piece" else "checkbox"))
    held = []
    page.route("**/modes/main/settings", lambda route: held.append(route))
    fields[0].fill("2")
    fields[0].press("Enter")
    _until(page, lambda: held)  # the first tab's write is on its way
    fields[1].check()
    _until(other, lambda: _server(other, site)["delivered"] == {"check:relics/lost-ring": {"pelt": 1}})
    held[0].continue_()
    _until(page, lambda: "check:relics/map-piece" in _server(page, site)["delivered"])
    assert _server(page, site)["delivered"] == {"check:relics/map-piece": {"pelt": 2},
                                                "check:relics/lost-ring": {"pelt": 1}}
