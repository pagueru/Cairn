# ruff: noqa: INP001, D100, D103, F811 (tests/ is not a package; fixtures)
from __future__ import annotations

import json
from pathlib import Path

import pytest
from next_ui import frontier, open_next, page, site, sync_api

expect = sync_api.expect


@pytest.fixture
def located(frontier: Path) -> Path:
    """The test game with two entries that have places on the map, one with a translated name."""
    mode = frontier / "frontier" / "main"
    points = {"old-coin": [[-100, 100]], "lost-ring": [[-200, 200]]}
    (mode / "checklists" / "relics.locations.json").write_text(json.dumps(points))
    names = mode / "i18n" / "pt-BR.json"
    text = json.loads(names.read_text())
    text["check:relics/old-coin"] = {"name": "Moéda antiga"}
    names.write_text(json.dumps(text))
    return frontier


def _open(page, site: str) -> None:
    page.add_init_script("Object.defineProperty(navigator, 'languages', { get: () => ['pt-BR'] })")
    open_next(page, site)


def test_species_picker(located: Path, page, site: str) -> None:
    _open(page, site)
    button = page.get_by_role("button", name="Escolher o que procurar")
    expect(button).to_have_attribute("aria-expanded", "false")
    button.focus()
    page.keyboard.press("Enter")
    field = page.locator("#filters .species-filter")
    rows = page.locator("#filters .species-choice")
    expect(field).to_be_focused()
    expect(rows).to_have_count(2)  # "Map piece" has no places, the closed chapter stays out
    field.press_sequentially("moeda")  # no accent
    expect(rows).to_have_count(1)
    field.fill("old co")  # the English name
    expect(rows).to_have_count(1)
    expect(field).to_be_focused()
    rows.first.focus()
    page.keyboard.press("Space")
    expect(rows.first).to_have_attribute("aria-checked", "true")
    expect(rows.first).to_be_focused()
    expect(page.locator("#filters .species-row")).to_have_count(1)
    page.keyboard.press("Space")
    expect(page.locator("#filters .species-row")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(field).to_have_count(0)
    expect(button).to_be_focused()
    expect(button).to_have_attribute("aria-expanded", "false")


def test_groups_collapse_and_are_remembered(page, site: str) -> None:
    _open(page, site)
    section = page.locator("#filters .filters-group").first
    title = section.locator("h3 button")
    rows = section.locator(".filters-row")
    expect(title).to_have_attribute("aria-expanded", "true")
    expect(rows.first).to_be_visible()
    layers = section.locator(".filters-switch").evaluate_all("(n) => n.map((b) => b.ariaChecked)")
    title.focus()
    page.keyboard.press("Enter")
    expect(title).to_have_attribute("aria-expanded", "false")
    expect(title).to_be_focused()
    expect(rows.first).to_be_hidden()
    assert section.locator(".filters-switch").evaluate_all("(n) => n.map((b) => b.ariaChecked)") == layers
    expect(section.locator(".filters-on")).to_contain_text("ligado")
    section.locator("[data-group]").click()  # "Ocultar" still switches the pins, collapsed or not
    expect(section.locator(".filters-on")).to_have_count(0)
    page.reload()
    page.wait_for_selector('html[data-ready="true"]')
    expect(title).to_have_attribute("aria-expanded", "false")
    title.click()
    expect(rows.first).to_be_visible()


@pytest.fixture
def scarce(located: Path) -> Path:
    """old-coin has a point, lost-ring only a habitat area, map-piece only a switched-off mode."""
    checklists = located / "frontier" / "main" / "checklists"
    (checklists / "relics.locations.json").write_text(json.dumps({"old-coin": [[-100, 100]]}))
    (checklists / "relics.locations.local.json").write_text(json.dumps({
        "source": "x", "groups": [{"id": "night", "name": "Night", "on": False}],
        "items": {"lost-ring": {"label": "Lives near", "points": [[-200, 200]]},
                  "map-piece": {"groups": {"night": [[-300, 300]]}}},
    }))
    return located


def test_species_with_no_spot_to_show_is_not_offered(scarce: Path, page, site: str) -> None:
    _open(page, site)
    page.get_by_role("button", name="Escolher o que procurar").click()
    rows = page.locator("#filters .species-choice")
    expect(rows).to_have_count(2)
    expect(page.locator("#filters [data-choice='relics/map-piece']")).to_have_count(0)


def test_turning_species_on_moves_nothing_under_the_cursor(located: Path, page, site: str) -> None:
    _open(page, site)
    page.get_by_role("button", name="Escolher o que procurar").click()
    rows = page.locator("#filters .species-choice")
    expect(rows).to_have_count(2)

    def tops() -> list[float]:
        # Found and measured in one step: a redraw in between would leave detached rows, at 0.
        return page.evaluate("""() => [...document.querySelectorAll("#filters .species-choice")]
          .map((row) => row.getBoundingClientRect().y)""")

    before = tops()
    for i in range(2):
        rows.nth(i).click()
        expect(rows.nth(i)).to_have_attribute("aria-checked", "true")
        expect(rows.nth(i)).to_be_focused()
        assert tops() == before
        page.wait_for_load_state("networkidle")  # and after the points arrive and redraw
        assert tops() == before
    rows.nth(0).click()
    expect(rows.nth(0)).to_have_attribute("aria-checked", "false")
    assert tops() == before
