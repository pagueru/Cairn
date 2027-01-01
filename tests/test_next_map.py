# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
# ruff: noqa: F811 (pytest takes the imported fixtures by argument name)
from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

import pytest
from next_ui import frontier as base_frontier
from next_ui import open_next, page, site
from playwright.sync_api import expect
from test_cairn import write_game

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page

API = "/api/games/frontier/modes/main"
ANIMALS = 21
CROWD = 5000
FEW_HUNDRED = 500


@pytest.fixture
def frontier(base_frontier: Path) -> Path:
    """The test game plus species with points, and a second game with no map."""
    checklists = base_frontier / "frontier" / "main" / "checklists"
    items = [{"id": f"a{n}", "name": f"Animal {n}"} for n in range(ANIMALS)]
    items.append({"id": "crowd", "name": "Crowd"})
    items.append({"id": "shy", "name": "Shy", "secret": True})
    animals = {"name": "Animals", "sections": [{"id": "all", "name": "All", "items": items}]}
    (checklists / "animals.yaml").write_text(json.dumps(animals))
    # a0 has two points in the open, one far from them and one inside the closed region.
    points = {f"a{n}": [[-300, 100 + n]] for n in range(ANIMALS)}
    points["a0"] = [[-300, 100], [-310, 110], [-100, 700], [-550, 700]]
    # Spread over the whole map, clear of the closed region.
    points["crowd"] = [[-(n % 100) * 6, (n // 100) * 11] for n in range(CROWD)]
    points["shy"] = [[-300, 300]]
    assets = base_frontier / "frontier" / "assets"
    (assets / "crowd.png").write_bytes((assets / "maps" / "plains.png").read_bytes())
    icons = {"animals/crowd": "crowd.png"}
    (base_frontier / "frontier" / "main" / "icons.local.json").write_text(json.dumps(icons))
    (checklists / "animals.locations.json").write_text(json.dumps(points))
    section = {"id": "s", "name": "S", "items": [{"id": "q", "name": "Q"}]}
    quest = {"name": "Quests", "sections": [section]}
    write_game(
        base_frontier,
        game={"format": 1, "id": "quest", "name": "Quest"},
        modes={"main": ({"id": "main", "name": "Main"}, {})},
        checklists={"main": {"quests": quest}},
    )
    return base_frontier


def front(page: Page, call: str) -> None:
    """Calls a ctx action the way another front would."""
    page.evaluate(f"async () => {{ const ctx = window.testCtx; {call} }}")


def start(page: Page, site: str) -> None:
    # Another front's view of ctx: the map mounts with the same object.
    def expose(route) -> None:  # noqa: ANN001
        response = route.fetch()
        loop = "for (const [selector, mount] of fronts)"
        body = response.text().replace(loop, f"window.testCtx = ctx;\n  {loop}")
        route.fulfill(response=response, body=body)

    page.route("**/next/js/main.js*", expose)
    open_next(page, site)


def pin(page: Page, key: str):  # noqa: ANN201
    return page.locator(f'.pin[data-key="marker:{key}"]')


def test_only_missing_pins_show_by_default(page: Page, site: str) -> None:
    found = {"item": "marker:bones/femur", "done": True}
    assert page.request.put(f"{site}{API}/progress", data=found).ok
    open_next(page, site)
    expect(pin(page, "towns/dustwater")).to_have_count(1)
    expect(pin(page, "relics/old-coin")).to_have_count(1)
    expect(pin(page, "bones/femur")).to_have_count(0)
    expect(pin(page, "shops/gunsmith")).to_have_count(0)


def test_close_pins_become_a_count(page: Page, site: str) -> None:
    open_next(page, site)
    cluster = page.locator(".cluster")
    expect(cluster).to_have_text("3")
    cluster.click()
    for name in ("rib", "skull", "jaw"):
        expect(pin(page, f"bones/{name}")).to_have_count(1)
    expect(cluster).to_have_count(0)


def test_hidden_region_stays_out(page: Page, site: str) -> None:
    open_next(page, site)
    expect(pin(page, "bones/femur")).to_have_count(1)
    assert "Hidden bone" not in page.content()


def test_nearest_walks_through_what_is_left(page: Page, site: str) -> None:
    start(page, site)
    selected = page.locator(".pin.selected")
    page.locator("#nearest").click()
    first = selected.get_attribute("data-key")
    page.locator("#nearest").click()
    expect(selected).not_to_have_attribute("data-key", first)


def test_marking_keeps_the_other_pins(page: Page, site: str) -> None:
    start(page, site)
    pin(page, "towns/dustwater").evaluate("node => { node.dataset.same = 'yes' }")
    front(page, "await ctx.markDone('marker:bones/femur', true)")
    expect(pin(page, "bones/femur")).to_have_count(0)
    expect(pin(page, "towns/dustwater")).to_have_attribute("data-same", "yes")


def test_focus_turns_the_layer_on_and_opens_the_sheet(page: Page, site: str) -> None:
    found = {"item": "marker:bones/femur", "done": True}
    assert page.request.put(f"{site}{API}/progress", data=found).ok
    start(page, site)
    front(page, "ctx.focusMarker('marker:bones/femur'); ctx.focusMarker('marker:shops/gunsmith')")
    expect(pin(page, "shops/gunsmith")).to_have_class(re.compile("selected"))
    expect(pin(page, "bones/femur")).to_have_count(1)
    assert page.evaluate("() => testCtx.store.get().onlyMissing") is False


def test_species_points_show_and_pins_fade(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    # The point inside the closed region is left out.
    expect(page.locator("path.species-dot")).to_have_count(3)
    expect(pin(page, "towns/dustwater")).to_have_css("opacity", "0.4")
    front(page, "ctx.hideSpecies('animals/a0')")
    expect(page.locator("path.species-dot")).to_have_count(0)
    expect(pin(page, "towns/dustwater")).to_have_css("opacity", "1")


def test_species_within_an_area_then_everywhere(page: Page, site: str) -> None:
    start(page, site)
    circle = "{circle: {lat: -300, lng: 100, radius: 50}}"
    front(page, f"ctx.showSpecies('animals/a0', {{within: {circle}}})")
    expect(page.locator("path.species-dot")).to_have_count(2)
    front(page, "ctx.showSpecies('animals/a0')")
    expect(page.locator("path.species-dot")).to_have_count(3)


def test_heat_replaces_the_dots(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    expect(page.locator("path.species-dot")).to_have_count(3)
    front(page, "ctx.store.set({speciesMode: 'heat'})")
    expect(page.locator("canvas.where-heat")).to_have_count(1)
    expect(page.locator("path.species-dot")).to_have_count(0)


def test_heat_needs_a_species(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.store.set({speciesMode: 'heat'})")
    expect(page.locator("#nearest")).to_be_visible()
    expect(page.locator("canvas.where-heat")).to_have_count(0)


def test_twenty_species_at_most(page: Page, site: str) -> None:
    start(page, site)
    front(page, "for (let n = 0; n < 21; n++) ctx.showSpecies(`animals/a${n}`)")
    expect(page.locator("#notice")).to_contain_text("Animal 0 was turned off")
    keys = page.evaluate("() => [...testCtx.store.get().species.keys()]")
    assert keys == [f"animals/a{n}" for n in range(1, ANIMALS)]


def test_late_points_are_dropped(page: Page, site: str) -> None:
    held = []
    page.route("**/locations/animals/a0", held.append)
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    page.wait_for_function("() => testCtx.store.get().species.size === 1")
    front(page, "ctx.hideSpecies('animals/a0')")
    with page.expect_response("**/locations/animals/a0"):
        held[0].continue_()
    page.wait_for_timeout(200)
    expect(page.locator("path.species-dot")).to_have_count(0)
    assert page.evaluate("() => testCtx.store.get().species.size") == 0


def test_species_are_remembered(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    expect(page.locator("path.species-dot")).to_have_count(3)
    page.reload()
    expect(page.locator("path.species-dot")).to_have_count(3)


def test_a_game_without_a_map_says_so(page: Page, site: str) -> None:
    open_next(page, site, "/#quest/main")
    expect(page.locator("#map")).to_have_text("This game has no map.")
    expect(page.locator("#nearest")).to_have_count(0)


def test_area_is_drawn_without_inner_edges(page: Page, site: str) -> None:
    start(page, site)
    halves = [[[-100, 100], [-100, 300], [-300, 300]], [[-100, 100], [-300, 300], [-300, 100]]]
    front(page, f"ctx.map.showArea({halves})")
    outline = page.locator("#map .leaflet-overlay-pane path[stroke-width='2.5']")
    expect(outline).to_have_count(1)
    sides = 4
    assert outline.get_attribute("d").count("M") == sides
    front(page, "ctx.map.showArea(null)")
    expect(outline).to_have_count(0)


def test_a_dot_opens_the_sheet_with_the_spot(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a1')")
    page.locator("path.species-dot").click()
    panel = page.evaluate("() => testCtx.store.get().panel")
    assert panel["key"] == "check:animals/a1"
    assert panel["point"] == {
        "kind": "point",
        "point": [-300, 101],
        "group": None,
        "layer": {"areasLabel": None, "areasSource": None, "note": None},
    }


def test_a_count_says_what_is_in_it(page: Page, site: str) -> None:
    open_next(page, site)
    page.locator(".cluster").hover()
    expect(page.locator(".leaflet-tooltip")).to_have_text("3 Bones")


def test_pictures_are_only_made_near_the_view(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/crowd')")
    page.wait_for_function(
        "() => testCtx.store.get().species.get('animals/crowd')?.loading === false"
    )
    page.wait_for_timeout(600)  # the zoom that fits the species is still running
    front(page, "ctx.focusMarker('marker:bones/femur'); ctx.store.set({panel: null})")
    page.locator("#map .leaflet-control-zoom-in").click()
    page.wait_for_timeout(600)
    assert page.locator("#map .leaflet-marker-icon").count() < FEW_HUNDRED
    assert page.locator("path.species-dot").count() == 0
    box = page.locator("#map").bounding_box()
    # A point of the crowd near the middle of the view, four pixels to the unit at zoom 2.
    centre = page.evaluate("() => testCtx.map.centre()")
    lat, lng = -306, 495  # one of the crowd's columns
    page.mouse.click(
        box["x"] + box["width"] / 2 + (lng - centre["lng"]) * 4,
        box["y"] + box["height"] / 2 + (centre["lat"] - lat) * 4,
    )
    assert page.evaluate("() => testCtx.store.get().panel.key") == "check:animals/crowd"


def test_a_done_secret_species_can_be_shown(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/shy')")
    assert page.evaluate("() => testCtx.store.get().species.size") == 0
    front(page, "await ctx.markDone('check:animals/shy', true); ctx.showSpecies('animals/shy')")
    expect(page.locator("path.species-dot")).to_have_count(1)


def test_limiting_a_remembered_species_keeps_it(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    expect(page.locator("path.species-dot")).to_have_count(3)
    circle = "{circle: {lat: -300, lng: 100, radius: 50}}"
    front(page, f"ctx.showSpecies('animals/a0', {{within: {circle}}})")
    expect(page.locator("path.species-dot")).to_have_count(2)
    page.reload()
    expect(page.locator("path.species-dot")).to_have_count(3)


def test_mode_filter_is_remembered(page: Page, site: str) -> None:
    start(page, site)
    front(page, "ctx.store.set({speciesGroups: {night: false}})")
    page.evaluate(
        """() => {
          const all = JSON.parse(localStorage.getItem('cairn:next:species-modes'));
          all['frontier/main'].junk = 'x';
          localStorage.setItem('cairn:next:species-modes', JSON.stringify(all));
        }"""
    )
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    assert page.evaluate("() => testCtx.store.get().speciesGroups") == {"night": False}


def test_restored_species_draw_once(page: Page, site: str) -> None:
    start(page, site)
    front(page, "for (const n of [0, 1, 2]) ctx.showSpecies(`animals/a${n}`)")
    expect(page.locator("path.species-dot")).to_have_count(5)
    page.add_init_script(
        """window.loaded = [];
        let ctx;
        Object.defineProperty(window, 'testCtx', { get: () => ctx, set(value) {
          ctx = value;
          ctx.store.subscribe(['species'], (s) => window.loaded.push(
            [...s.species.values()].filter((r) => !r.loading).length));
        } });"""
    )
    page.reload()
    expect(page.locator("path.species-dot")).to_have_count(5)
    assert page.evaluate("() => [...new Set(window.loaded)]") == [0, 3]


def test_a_species_can_be_shown_without_moving_the_map(page: Page, site: str) -> None:
    start(page, site)
    view = "() => [testCtx.mapView().zoom, testCtx.map.centre()]"
    before = page.evaluate(view)
    front(page, "ctx.showSpecies('animals/a1', {fit: false})")
    expect(page.locator("path.species-dot")).to_have_count(1)
    page.wait_for_timeout(600)
    assert page.evaluate(view) == before
    front(page, "ctx.showSpecies('animals/a1')")
    page.wait_for_timeout(600)
    assert page.evaluate(view) != before


def test_a_click_on_a_dot_stays_off_the_map(page: Page, site: str) -> None:
    # The map itself, to hear what reaches it.
    def expose(route) -> None:  # noqa: ANN001
        response = route.fetch()
        hook = "\nL.Map.addInitHook(function () { window.testMap = this; });"
        route.fulfill(response=response, body=response.text() + hook)

    page.route("**/vendor/leaflet/leaflet.js*", expose)
    start(page, site)
    front(page, "ctx.showSpecies('animals/a1')")
    page.wait_for_timeout(600)
    page.evaluate("() => { window.clicks = 0; testMap.on('click', () => window.clicks++) }")
    page.locator("path.species-dot").click()
    assert page.evaluate("() => testCtx.store.get().panel.key") == "check:animals/a1"
    assert page.evaluate("() => window.clicks") == 0


def test_a_group_with_fill_colours_its_dots(page: Page, site: str) -> None:
    groups = [
        {"id": "ring", "name": "Ring", "fill": False, "points": [[10, 10]]},
        {"id": "solid", "name": "Solid", "fill": True, "points": [[-10, -10]]},
    ]
    page.route("**/locations/animals/a0", lambda r: r.fulfill(
        json={**r.fetch().json(), "points": [], "groups": groups}))
    start(page, site)
    front(page, "ctx.showSpecies('animals/a0')")
    dots = page.locator("path.species-dot")
    expect(dots).to_have_count(2)
    colour = dots.first.get_attribute("stroke")
    assert sorted(dots.nth(i).get_attribute("fill") for i in range(2)) == sorted(["#fff", colour])
