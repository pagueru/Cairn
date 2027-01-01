# ruff: noqa: INP001, D100, D103, E501, F811, PLR2004 (tests/ is not a package; JS inline; fixtures)
from __future__ import annotations

from typing import TYPE_CHECKING

from next_ui import frontier, open_next, page, site, sync_api

if TYPE_CHECKING:
    from playwright.sync_api import Page

expect = sync_api.expect
MOUNTS = "for (const [selector, mount] of fronts)"


def _expose(route) -> None:  # noqa: ANN001
    response = route.fetch()
    body = response.text().replace(MOUNTS, f"window.ctx = ctx;\n  {MOUNTS}")
    route.fulfill(response=response, body=body)


def _open(page: Page, site: str) -> None:
    """Open the app with its ctx on window, so tests can spy on other fronts' actions."""
    page.route("**/next/js/main.js*", _expose)
    open_next(page, site)


def _tick(page: Page, site: str, key: str) -> None:
    api = f"{site}/api/games/frontier/modes/main/progress"
    assert page.request.put(api, data={"item": key, "done": True}).ok


def _count(page: Page, layer: str):  # noqa: ANN202
    return page.locator(f'#filters [data-count="{layer}"]')


def _name(page: Page, category: str):  # noqa: ANN202
    return page.locator(f'#filters [data-name="{category}"]')


def _layers(page: Page) -> list[str]:
    return page.evaluate("() => [...window.ctx.store.get().layers]")


def test_layer_switch_adds_and_removes_layer(page: Page, site: str) -> None:
    _open(page, site)
    switch = page.locator('[data-layer="shops"]')
    expect(switch).to_have_attribute("aria-checked", "false")
    switch.focus()
    page.keyboard.press("Space")
    expect(switch).to_have_attribute("aria-checked", "true")
    expect(switch).to_be_focused()
    assert "shops" in _layers(page)
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "false")
    assert "shops" not in _layers(page)


def test_counts_follow_the_filter(page: Page, site: str) -> None:
    _open(page, site)
    # Server totals: the hidden bone and the closed relic count too.
    expect(_count(page, "bones")).to_have_text("5")
    expect(_count(page, "relics")).to_have_text("4")
    expect(_count(page, "shops")).to_have_text("2")
    _tick(page, site, "marker:bones/rib")
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    expect(_count(page, "bones")).to_have_text("4")
    page.get_by_role("button", name="Everything").click()
    expect(_count(page, "bones")).to_have_text("5")
    page.get_by_role("button", name="Only what's left").click()
    for item in ("old-coin", "lost-ring", "map-piece"):
        _tick(page, site, f"check:relics/{item}")
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    expect(_count(page, "relics")).to_have_text("1")
    _tick(page, site, "check:relics/secret-relic")
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    expect(_count(page, "relics")).to_have_text("complete")


def test_count_follows_a_tick_in_the_list(page: Page, site: str) -> None:
    _open(page, site)
    _name(page, "bones").click()
    page.locator("#panel input[type=checkbox]").first.click()  # the row leaves the list
    expect(_count(page, "bones")).to_have_text("4")


def test_empty_list_says_what_is_left_is_closed(page: Page, site: str) -> None:
    for pin in ("rib", "skull", "jaw", "femur"):
        _tick(page, site, f"marker:bones/{pin}")
    _open(page, site)
    expect(_count(page, "bones")).to_have_text("1")
    _name(page, "bones").click()
    panel = page.locator("#panel")
    expect(panel).to_contain_text("What is left is not on the map yet.")
    expect(panel).not_to_contain_text("Nothing left here.")


def test_list_controls_keep_focus_across_redraws(page: Page, site: str) -> None:
    _open(page, site)
    _name(page, "relics").click()
    panel = page.locator("#panel")
    for control in (
        panel.get_by_role("button", name="Old coin"),
        panel.get_by_role("button", name="Reveal"),
        panel.get_by_role("button", name="Close"),
    ):
        control.focus()
        page.evaluate("window.ctx.store.set({ summary: { ...window.ctx.store.get().summary } })")
        expect(control).to_be_focused()


def test_failed_tick_of_the_last_item_keeps_focus(page: Page, site: str) -> None:
    for pin in ("rib", "skull", "jaw"):
        _tick(page, site, f"marker:bones/{pin}")
    _open(page, site)
    page.route("**/modes/main/progress", lambda route: route.fulfill(status=500, body="no"))
    _name(page, "bones").click()
    panel = page.locator("#panel")
    box = panel.locator("input[type=checkbox]")
    box.focus()
    page.keyboard.press("Space")
    expect(page.locator("#notice")).to_contain_text("Could not save")
    expect(box).to_have_count(1)
    expect(panel.get_by_role("button", name="Close")).to_be_focused()


def test_group_button_switches_every_layer(page: Page, site: str) -> None:
    _open(page, site)
    buttons = page.locator("#filters [data-group]")
    for button in buttons.all():
        expect(button).to_have_text("Hide")
        button.click()
        expect(button).to_have_text("Show")
    assert _layers(page) == []
    for button in buttons.all():
        button.click()
    assert set(_layers(page)) == {"bones", "shops", "towns", "relics"}


def test_filters_hide_and_stay_hidden(page: Page, site: str) -> None:
    _open(page, site)
    toggle = page.locator("#map-tools > #filters-toggle:first-child")
    before = page.locator("#map-area").bounding_box()["width"]
    toggle.click()
    expect(page.locator("#filters")).to_be_hidden()
    expect(toggle).to_be_focused()
    assert page.locator("#map-area").bounding_box()["width"] - before >= 290
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    expect(page.locator("#filters")).to_be_hidden()
    toggle.click()
    expect(page.locator("#filters")).to_be_visible()


def test_narrow_window_starts_without_filters(page: Page, site: str) -> None:
    page.set_viewport_size({"width": 900, "height": 700})
    _open(page, site)
    expect(page.locator("#filters")).to_be_hidden()
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    page.locator("#filters-toggle").click()
    expect(page.locator("#filters")).to_be_visible()


def test_no_double_scroll(page: Page, site: str) -> None:
    nested = """() => {
      const scrolls = [...document.querySelectorAll("body *")].filter((n) =>
        n.scrollHeight > n.clientHeight && ["auto", "scroll"].includes(getComputedStyle(n).overflowY));
      return scrolls.filter((a) => scrolls.some((b) => a !== b && a.contains(b))).map((n) => n.id || n.className);
    }"""
    _open(page, site)
    for width, height in ((1440, 900), (1280, 720), (1280, 200)):
        page.set_viewport_size({"width": width, "height": height})
        _name(page, "relics").click()
        assert page.evaluate(nested) == []


def test_category_name_opens_its_list_beside_the_map(page: Page, site: str) -> None:
    _open(page, site)
    page.evaluate("""() => { window.went = []; window.ctx.provide("focusMarker", (key) => {
      window.went.push(key); window.ctx.openPanel({ type: "point", key }); }); }""")
    panel = page.locator("#panel")
    expect(panel).to_be_hidden()
    page.set_viewport_size({"width": 1440, "height": 220})
    _name(page, "bones").click()
    expect(panel).to_be_visible()
    rows = panel.locator(".panel-list [data-open]")
    expect(rows).to_have_text(["Rib", "Skull", "Jaw", "Femur"])
    assert page.locator("#map-area").bounding_box()["width"] > 0
    panel.evaluate("(n) => { n.scrollTop = 60; }")
    top = panel.evaluate("(n) => n.scrollTop")
    assert top > 0
    # dispatch_event: a real click would first scroll the row into view.
    rows.nth(2).dispatch_event("click")
    assert page.evaluate("window.went") == ["marker:bones/jaw"]
    expect(panel.locator(".panel-list")).to_have_count(0)
    expect(panel).to_be_visible()
    page.evaluate("async () => (await import('/next/js/list.js')).backToList(window.ctx)")
    expect(rows).to_have_count(4)
    assert panel.evaluate("(n) => n.scrollTop") == top
    panel.get_by_role("button", name="Close").click()
    expect(panel).to_be_hidden()
    expect(_name(page, "bones")).to_be_focused()


def test_list_with_entries_shows_sections_and_closed_ones(page: Page, site: str) -> None:
    _open(page, site)
    _name(page, "relics").click()
    panel = page.locator("#panel")
    for text in ("Old coin", "Lost ring", "Map piece", "Chapter 2 · 1 item hidden"):
        expect(panel).to_contain_text(text)
    assert "Secret relic" not in page.content()
    # An entry without a pin opens its sheet instead of the map.
    panel.get_by_role("button", name="Map piece").click()
    assert page.evaluate("window.ctx.store.get().panel") == {"type": "entry", "key": "check:relics/map-piece"}
    _name(page, "relics").click()
    asked = []
    page.on("dialog", lambda dialog: (asked.append(dialog.message), dialog.accept()))
    panel.get_by_role("button", name="Reveal").click()
    expect(panel).to_contain_text("Secret relic")
    assert asked == ["Reveal everything up to Chapter 2? This may show story spoilers."]


def test_ticking_in_the_list_keeps_keyboard_focus(page: Page, site: str) -> None:
    _open(page, site)
    _name(page, "bones").click()
    boxes = page.locator("#panel input[type=checkbox]")
    boxes.nth(1).focus()
    page.keyboard.press("Space")
    expect(boxes).to_have_count(3)
    expect(page.locator('#panel input[data-focus="marker:bones/jaw"]')).to_be_focused()
    page.get_by_role("button", name="Everything").click()
    expect(boxes).to_have_count(4)
    boxes.nth(0).focus()
    page.keyboard.press("Space")
    expect(boxes.nth(0)).to_be_checked()
    expect(boxes.nth(0)).to_be_focused()


SPECIES = """() => {
  const spec = (colour, n) => ({ colour, within: null, points: Array(n).fill({}), groups: [], areas: null });
  window.hidden = [];
  window.ctx.provide("hideSpecies", (key) => {
    window.hidden.push(key);
    const next = new Map(window.ctx.store.get().species);
    next.delete(key);
    window.ctx.store.set({ species: next });
  });
  const areas = window.ctx.store.get().areas || { types: [], regions: [] };
  window.ctx.store.set({
    areas: { ...areas, groups: [{ id: "day", name: "By day", on: true, note: "Daylight" }, { id: "night", name: "By night", on: false }] },
    species: new Map([["relics/old-coin", spec("#ff8800", 3)], ["relics/lost-ring", spec("#00aaff", 1)]]),
  });
}"""


def _species(page: Page, site: str) -> None:
    _open(page, site)
    # Wait for main.js's own areas answer, or it would overwrite the test's.
    page.wait_for_function("window.ctx.store.get().areas !== null")
    page.evaluate(SPECIES)


def test_species_rows_follow_the_store(page: Page, site: str) -> None:
    _species(page, site)
    rows = page.locator("#filters .species-row")
    expect(rows).to_have_count(2)
    expect(rows.nth(0)).to_contain_text("3 points")
    expect(rows.nth(1)).to_contain_text("1 point")
    expect(rows.nth(1)).not_to_contain_text("1 points")
    assert rows.nth(0).locator(".dot").evaluate("(n) => getComputedStyle(n).backgroundColor") == "rgb(255, 136, 0)"
    rows.nth(0).get_by_role("button", name="Old coin", exact=True).click()
    assert page.evaluate("window.ctx.store.get().panel") == {"type": "entry", "key": "check:relics/old-coin"}
    rows.nth(0).get_by_role("button", name="Turn off Old coin").click()
    expect(rows).to_have_count(1)
    page.locator("#filters").get_by_role("button", name="Clear").click()
    expect(rows).to_have_count(0)
    assert page.evaluate("window.hidden") == ["relics/old-coin", "relics/lost-ring"]


def test_heat_and_mode_filters_only_with_a_species(page: Page, site: str) -> None:
    _open(page, site)
    expect(page.get_by_role("button", name="Heat map")).to_have_count(0)
    page.wait_for_function("window.ctx.store.get().areas !== null")
    page.evaluate(SPECIES)
    page.get_by_role("button", name="Heat map").click()
    assert page.evaluate("window.ctx.store.get().speciesMode") == "heat"
    expect(page.get_by_label("By day")).to_be_checked()
    expect(page.get_by_label("By night")).not_to_be_checked()
    page.get_by_label("By night").check()
    assert page.evaluate("window.ctx.store.get().speciesGroups") == {"night": True}
    page.get_by_role("button", name="Points", exact=True).click()
    assert page.evaluate("window.ctx.store.get().speciesMode") == "points"


def test_choose_button_goes_to_the_search(page: Page, site: str) -> None:
    _open(page, site)
    page.get_by_role("button", name="Choose what to look for").click()
    expect(page.locator("#search-slot input")).to_be_focused()


def test_portuguese_interface(page: Page, site: str) -> None:
    page.add_init_script("Object.defineProperty(navigator, 'languages', { get: () => ['pt-BR'] })")
    _open(page, site)
    expect(page.locator("#filters-toggle")).to_have_text("Ocultar filtros")
    expect(page.get_by_role("button", name="Só o que falta")).to_be_visible()
    _name(page, "bones").click()
    expect(page.locator("#panel h2")).to_have_text("Ossos")


def test_counted_need_shows_on_the_right_of_the_list(page: Page, site: str) -> None:
    _open(page, site)
    page.evaluate("""() => {
      const { summary } = window.ctx.store.get();
      window.ctx.store.set({ summary: { ...summary, needs: { "check:relics/old-coin": { have: 2, want: 5 } } } });
    }""")
    _name(page, "relics").click()
    rows = page.locator("#panel .list-row")
    expect(rows.nth(0)).to_contain_text("2 of 5")
    expect(rows.nth(1)).not_to_contain_text(" of ")
    name, need = rows.nth(0).locator("[data-open]"), rows.nth(0).get_by_text("2 of 5")
    assert need.bounding_box()["x"] > name.bounding_box()["x"]


def test_species_count_follows_modes_and_closed_regions(page: Page, site: str) -> None:
    _species(page, site)
    page.evaluate("""() => {
      const base = { colour: "#ff8800", within: null, map: "plains", points: [], areas: null };
      window.ctx.store.set({ species: new Map([
        ["relics/old-coin", { ...base, areas: [], groups: [
          { id: "day", on: true, points: [[-100, 100], [-110, 100], [-550, 700]] },
          { id: "night", on: false, points: [[-120, 100]] }] }],
        ["relics/lost-ring", { ...base, groups: [], areas: [[-100, 100]] }],
      ]) });
    }""")
    rows = page.locator("#filters .species-row")
    expect(rows.nth(0)).to_contain_text("2 points")
    expect(rows.nth(1)).to_contain_text("area only")
    page.get_by_label("By night").check()
    expect(rows.nth(0)).to_contain_text("3 points")


def test_count_hint_gives_done_of_total(page: Page, site: str) -> None:
    _tick(page, site, "marker:bones/rib")
    _open(page, site)
    for mode in ("Only what's left", "Everything"):
        page.get_by_role("button", name=mode).click()
        expect(_count(page, "bones")).to_have_attribute("title", "1 of 5")
    assert _count(page, "shops").get_attribute("title") is None
