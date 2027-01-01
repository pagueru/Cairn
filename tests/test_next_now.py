# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
import yaml
from next_ui import frontier as base_frontier
from next_ui import open_next, page, site
from playwright.sync_api import expect
from test_cairn import joaat, make_rdr2_save

if TYPE_CHECKING:
    from playwright.sync_api import Page

KEY = bytes(range(32))
BASE = "/api/games/frontier/modes/main"
SHOTS = Path(os.environ.get("CAIRN_SHOTS", "/nonexistent"))


@pytest.fixture
def frontier(base_frontier: Path, monkeypatch: pytest.MonkeyPatch) -> Path:  # noqa: F811
    """The test game plus recipes, a bag read from a save and a list counted from others."""
    monkeypatch.setenv("CAIRN_RDR2_SAVE_KEY", KEY.hex())
    game = base_frontier / "frontier"
    config = yaml.safe_load((game / "game.yaml").read_text())
    config["platforms"] = {"save": {"format": "rdr2"}}
    (game / "game.yaml").write_text(yaml.safe_dump(config))
    mode = game / "main"

    def checklist(list_id: str, name: str, items: list[dict]) -> None:
        data = {"name": name, "sections": [{"id": "s", "name": "All", "items": items}]}
        (mode / "checklists" / f"{list_id}.yaml").write_text(yaml.safe_dump(data))

    checklist("gear", "Gear", [
        {"id": "hat", "name": "Hat"}, {"id": "belt", "name": "Belt"},
        {"id": "coat", "name": "Coat", "save": "mission:aaa"},
        *({"id": f"cap{i}", "name": f"Cap {i}"} for i in range(1, 8)),
    ])
    checklist("goals", "Goals", [
        {"id": "finds", "name": "Find three relics",
         "needs": {"of": "checklist:relics", "count": 3}},
    ])
    pelt = {"id": "pelt", "name": "Hare pelt", "save": f"0x{joaat('pelt'):08x}"}
    fang = {"id": "fang", "name": "Wolf fang", "qty": 6}
    guide = {"items": {"hat": {"ingredients": [pelt]}, "belt": {"ingredients": [pelt, fang]}}}
    guide["items"].update({f"cap{i}": {"ingredients": [pelt]} for i in range(1, 8)})
    (mode / "icons.local.json").write_text(json.dumps({"gear/hat": "hat.png"}))
    (game / "assets" / "hat.png").write_bytes(b"png")
    (mode / "checklists" / "gear.guide.local.json").write_text(json.dumps(guide))
    (mode / "inventory.local.json").write_text(json.dumps({
        "groups": [{"id": "bag", "name": "Bag"}],
        "places": {"409f50cb": {"id": "bag", "label": "Bag", "group": "bag"}},
        "items": {f"{joaat('pelt'):08x}": {"name": "Hare pelt"}},
    }))
    return base_frontier


def seed(page: Page, site: str) -> None:  # noqa: F811
    save = make_rdr2_save(KEY, {"aaa": 2}, items={"pelt": 1})
    sent = page.request.post(f"{site}{BASE}/sync/save", data=save)
    assert sent.ok, sent.text()
    page.wait_for_timeout(1100)  # times are stored to the second: the chart needs two
    for item in ("marker:bones/rib", "check:relics/old-coin"):
        assert page.request.put(f"{site}{BASE}/progress", data={"item": item, "done": True}).ok


def open_now(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    page.get_by_role("button", name="Now", exact=True).click()


def expose_store(page: Page) -> None:  # noqa: F811
    """The panel belongs to another front: read what was asked of it from the store."""
    def patch(route) -> None:  # noqa: ANN001
        mark = "  for (const [selector, mount] of fronts)"
        body = route.fetch(
            ).text().replace(mark, "  window.store = store;\n  window.ctx = ctx;\n" + mark
        )
        route.fulfill(body=body, content_type="text/javascript")

    page.route("**/next/js/main.js*", patch)


def test_now_shows_the_five_blocks(page: Page, site: str) -> None:  # noqa: F811
    seed(page, site)
    open_now(page, site)
    screen = page.locator("#screen-now")
    expect(screen.locator("h2")).to_have_count(5)
    expect(screen.locator('[data-block="changed"] .entry')).to_have_count(3)
    expect(screen.locator('[data-block="ready"]')).to_contain_text("Hat")
    expect(screen.locator('[data-block="one-short"]')).to_contain_text("Missing 6 × Wolf fang")
    expect(screen.locator('[data-block="almost"]')).to_contain_text("Relics")
    expect(screen.locator('[data-block="almost"]')).not_to_contain_text("Goals")
    expect(screen.locator('[data-block="full"]')).to_contain_text("1 of 3")
    if SHOTS.is_dir():
        page.screenshot(path=str(SHOTS / "now.png"))


def test_now_rows_open_the_sheet(page: Page, site: str) -> None:  # noqa: F811
    seed(page, site)
    expose_store(page)
    open_now(page, site)
    page.locator('#screen-now [data-block="ready"] [data-key="check:gear/hat"]').click()
    assert page.evaluate("window.store.get().panel") == {"type": "entry", "key": "check:gear/hat"}
    page.locator('#screen-now [data-block="changed"] [data-key="marker:bones/rib"]').click()
    asked = page.evaluate("window.store.get().panel")
    assert asked == {"type": "point", "key": "marker:bones/rib"}
    page.locator('#screen-now [data-block="full"] .now-row').click()
    asked = page.evaluate("window.store.get().panel")
    assert asked == {"type": "entry", "key": "check:goals/finds"}
    page.evaluate(
        "window.asked = []; "
        "window.ctx.provide('openCollection', (id) => window.asked.push(id))"
    )
    page.locator('#screen-now [data-block="almost"] [data-goal="list:relics"]').click()
    page.locator('#screen-now [data-block="almost"] [data-goal="cat:bones"]').click()
    assert page.evaluate("window.asked") == ["list:relics", "cat:bones"]


def test_now_see_all_opens_the_rest_in_place(page: Page, site: str) -> None:  # noqa: F811
    seed(page, site)
    open_now(page, site)
    ready = page.locator('#screen-now [data-block="ready"]')
    expect(ready.locator(".now-row")).to_have_count(6)
    expect(ready.locator(".now-row img")).to_have_count(1)
    ready.get_by_role("button", name="See all").click()
    expect(ready.locator(".now-row")).to_have_count(8)
    expect(page.locator("#screen-now")).to_be_visible()
    expect(page.locator('#screen-now [data-block="one-short"] img')).to_have_count(0)


def test_now_says_when_recipes_could_not_load(page: Page, site: str) -> None:  # noqa: F811
    page.route("**/guides", lambda route: route.fulfill(status=500, body="{}"))
    open_now(page, site)
    ready = page.locator('#screen-now [data-block="ready"]')
    expect(ready).to_contain_text("Couldn't load what you can make")


def test_now_without_a_save_explains(page: Page, site: str) -> None:  # noqa: F811
    expose_store(page)
    open_now(page, site)
    changed = page.locator('#screen-now [data-block="changed"]')
    expect(changed.locator("h2")).to_have_text("What changed")
    expect(changed).to_contain_text("Nothing ticked yet")
    ready = page.locator('#screen-now [data-block="ready"]')
    expect(ready).to_contain_text("Import your save to see what you can make")
    page.evaluate("window.ctx.provide('openSave', () => { window.saveAsked = true })")
    ready.get_by_role("button", name="Import save").click()
    assert page.evaluate("window.saveAsked")
    # Coming back reads the history again.
    page.get_by_role("button", name="Map", exact=True).click()
    mark = {"item": "marker:bones/rib", "done": True}
    assert page.request.put(f"{site}{BASE}/progress", data=mark).ok
    page.get_by_role("button", name="Now", exact=True).click()
    expect(changed.locator(".entry")).to_have_count(1)


def test_history_keeps_chart_and_days(page: Page, site: str) -> None:  # noqa: F811
    seed(page, site)
    open_now(page, site)
    page.get_by_role("button", name="See the history").click()
    screen = page.locator("#screen-history")
    expect(screen.locator("h2")).to_have_text("History")
    expect(screen.locator(".chart-head h3")).to_contain_text("3 of ")
    expect(screen.locator("section h3")).to_have_count(1)
    expect(screen.locator(".entry")).to_have_count(3)
    expect(screen.locator(".chart svg .line")).to_have_count(1)
    screen.get_by_label("Show progress for").select_option("list:relics")
    expect(screen.locator(".chart-head h3")).to_contain_text("1 of ")
    if SHOTS.is_dir():
        page.screenshot(path=str(SHOTS / "history.png"))
