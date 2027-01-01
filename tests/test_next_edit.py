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

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page

API = "/api/games/frontier/modes/main"


@pytest.fixture
def frontier(base_frontier: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The test game on a server with editing on."""
    monkeypatch.setenv("CAIRN_EDITING", "1")
    return base_frontier


def answer(page: Page, path: str, body: dict, status: int = 200) -> None:
    page.route(f"**{path}", lambda route: route.fulfill(status=status, json=body))


def switch(page: Page):  # noqa: ANN201
    return page.get_by_role("switch", name="Edit points", include_hidden=True)


def edit_on(page: Page) -> None:
    page.get_by_role("button", name="Settings", exact=True).click()
    switch(page).click()
    page.keyboard.press("Escape")


def pin(page: Page, key: str):  # noqa: ANN201
    return page.locator(f'.pin[data-key="marker:{key}"]')


def click_empty_map(page: Page, dx: int = 60, dy: int = 60) -> None:
    box = page.locator("#map").bounding_box()
    page.mouse.click(box["x"] + box["width"] / 2 + dx, box["y"] + box["height"] / 2 + dy)


def markers(page: Page, site: str) -> dict:
    return {m["key"]: m for m in page.request.get(f"{site}{API}").json()["markers"]}


def test_edit_mode_only_when_allowed(page: Page, site: str) -> None:
    open_next(page, site)
    expect(switch(page)).to_have_count(1)
    expect(page.locator(".edit-banner")).to_be_hidden()
    edit_on(page)
    expect(page.locator(".edit-banner")).to_contain_text("Editing: click the map to add a point")
    page.locator(".edit-banner").get_by_role("button", name="Done").click()
    expect(page.locator(".edit-banner")).to_be_hidden()
    click_empty_map(page)
    expect(page.locator(".panel-edit")).to_be_hidden()

    answer(page, "/api/config", {"editing": False, "steam": False, "auth": "none"})
    open_next(page, site)
    expect(switch(page)).to_have_count(0)


@pytest.mark.parametrize(("admin", "count"), [(False, 0), (True, 1)])
def test_steam_sign_in_edits_only_as_admin(page: Page, site: str, admin: bool, count: int) -> None:  # noqa: FBT001
    answer(page, "/api/config", {"editing": True, "steam": False, "auth": "steam"})
    answer(page, "/auth/me", {"signed_in": True, "admin": admin, "name": "A"})
    open_next(page, site)
    expect(switch(page)).to_have_count(count)


def test_add_edit_move_delete_a_point(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    form = page.locator(".panel-edit")

    click_empty_map(page)
    form.get_by_label("Category").select_option("relics")
    form.get_by_label("Name").fill("Silver spur")
    form.get_by_label("Links (one per line)").fill("https://example.com/a")
    form.get_by_role("button", name="Add a point").click()
    expect(pin(page, "relics/silver-spur")).to_have_count(1)
    expect(form).to_be_hidden()
    assert markers(page, site)["marker:relics/silver-spur"]["links"] == ["https://example.com/a"]

    pin(page, "relics/silver-spur").click()
    actions = page.locator(".panel-edit-actions")
    actions.get_by_role("button", name="Edit").click()
    expect(form.get_by_label("Category")).to_have_count(0)
    form.get_by_label("Name").fill("Gold spur")
    form.get_by_label("Notes").fill("By the river")
    form.get_by_role("button", name="Save").click()
    expect(actions).to_be_visible()  # back on the point
    assert markers(page, site)["marker:relics/silver-spur"]["name"] == "Gold spur"

    before = markers(page, site)["marker:relics/silver-spur"]
    actions.get_by_role("button", name="Move").click()
    expect(page.locator(".edit-banner")).to_contain_text('Click the new position for "Gold spur"')
    with page.expect_response(re.compile("silver-spur")):
        click_empty_map(page, -120, 90)
    expect(page.locator(".edit-banner")).to_contain_text("click the map to add a point")
    after = markers(page, site)["marker:relics/silver-spur"]
    assert (after["lat"], after["lng"]) != (before["lat"], before["lng"])

    pin(page, "relics/silver-spur").click()
    ask = 'Delete "Gold spur" from the pack?'
    page.once("dialog", lambda d: d.accept() if d.message == ask else d.dismiss())
    actions.get_by_role("button", name="Delete").click()
    expect(pin(page, "relics/silver-spur")).to_have_count(0)
    expect(page.locator("#panel")).to_be_hidden()
    assert "marker:relics/silver-spur" not in markers(page, site)


def test_escape_cancels_a_move(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    before = markers(page, site)["marker:towns/dustwater"]
    pin(page, "towns/dustwater").click()
    page.locator(".panel-edit-actions").get_by_role("button", name="Move").click()
    page.keyboard.press("Escape")
    expect(page.locator(".edit-banner")).to_contain_text("click the map to add a point")
    click_empty_map(page)
    expect(page.locator(".panel-edit")).to_be_visible()
    assert markers(page, site)["marker:towns/dustwater"] == before


def test_failed_edit_keeps_the_form(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    answer(page, f"{API}/markers", {"detail": "that spot is off the map"}, 400)
    click_empty_map(page)
    form = page.locator(".panel-edit")
    form.get_by_label("Name").fill("Nowhere")
    click_empty_map(page, 100, 20)  # picking another spot keeps what was typed
    form.get_by_role("button", name="Add a point").click()
    expect(form.get_by_role("alert")).to_have_text("that spot is off the map")
    expect(form.get_by_label("Name")).to_have_value("Nowhere")


def test_translated_pack_edits_the_english_text(page: Page, site: str, frontier: Path) -> None:
    catalogue = {"marker:towns/dustwater": {"name": "Poeira"}}
    (frontier / "frontier" / "main" / "i18n" / "pt-BR.json").write_text(json.dumps(catalogue))
    page.add_init_script("localStorage.setItem('cairn:lang', 'pt-BR')")
    open_next(page, site)
    page.locator("#settings-slot button").click()
    page.locator("#settings-edit [role=switch]").click()
    page.keyboard.press("Escape")
    pin(page, "towns/dustwater").click()
    page.locator(".panel-edit-actions .btn").first.click()
    form = page.locator(".panel-edit")
    expect(form.locator("input[name=name]")).to_have_value("Dustwater")
    form.locator("textarea[name=notes]").fill("x")
    form.locator("button[type=submit]").click()
    expect(page.locator(".panel-sheet h2")).to_have_text("Poeira")


def start_move(page: Page, key: str) -> None:
    pin(page, key).click()
    page.locator(".panel-edit-actions").get_by_role("button", name="Move").click()


@pytest.mark.parametrize("leave", ["panel", "screen"])
def test_leaving_cancels_a_move(page: Page, site: str, leave: str) -> None:
    open_next(page, site)
    edit_on(page)
    before = markers(page, site)["marker:towns/dustwater"]
    start_move(page, "towns/dustwater")
    if leave == "panel":
        pin(page, "relics/old-coin").click()
    else:
        page.get_by_role("button", name="Now", exact=True).click()
        page.get_by_role("button", name="Map", exact=True).click()
    expect(page.locator(".edit-banner")).to_contain_text("click the map to add a point")
    assert markers(page, site)["marker:towns/dustwater"] == before


def test_a_map_click_keeps_the_form_of_an_existing_point(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    pin(page, "towns/dustwater").click()
    page.locator(".panel-edit-actions").get_by_role("button", name="Edit").click()
    form = page.locator(".panel-edit")
    form.get_by_label("Name").fill("Dust")
    click_empty_map(page)
    expect(form.get_by_label("Name")).to_have_value("Dust")


def test_escape_closes_the_form_and_asks_before_losing_text(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    form = page.locator(".panel-edit")
    click_empty_map(page)
    page.keyboard.press("Escape")  # nothing typed: no question
    expect(page.locator("#panel")).to_be_hidden()
    click_empty_map(page)
    form.get_by_label("Name").fill("Spur")
    asked = []
    page.once("dialog", lambda d: (asked.append(d.message), d.dismiss()))
    page.keyboard.press("Escape")
    expect(form.get_by_label("Name")).to_have_value("Spur")
    assert asked == ["Discard what you typed?"]
    page.once("dialog", lambda d: d.accept())
    page.keyboard.press("Escape")
    expect(page.locator("#panel")).to_be_hidden()


def test_point_actions_sit_under_the_title(page: Page, site: str) -> None:
    open_next(page, site)
    edit_on(page)
    pin(page, "towns/dustwater").click()
    head = page.locator(".panel-sheet header").bounding_box()
    actions = page.locator(".panel-edit-actions").bounding_box()
    first = page.locator(".panel-sheet > section").first.bounding_box()
    assert head["y"] + head["height"] <= actions["y"] + 1
    assert actions["y"] + actions["height"] <= first["y"] + 1
