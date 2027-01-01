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
