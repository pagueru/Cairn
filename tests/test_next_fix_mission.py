# ruff: noqa: INP001, F811 (tests/ is not a package; fixtures are imported)
"""Browser tests of the mission sheet and the link names in /next/."""

import json
from pathlib import Path

import pytest
import yaml
from next_ui import frontier, page, site  # noqa: F401
from test_next_panel import _open, _sheet, extras  # noqa: F401

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

LINKS = [
    "https://reddead.fandom.com/wiki/A",
    "https://reddead.fandom.com/wiki/B",
    "https://www.youtube.com/watch?v=x",
    "https://example.com/c",
]


@pytest.fixture(autouse=True)
def linked_pin(extras, frontier: Path) -> None:
    pins = frontier / "frontier" / "main" / "markers" / "relics.yaml"
    data = yaml.safe_load(pins.read_text())
    data[0]["links"] = LINKS
    pins.write_text(yaml.safe_dump(data))


def test_a_link_is_named_after_its_site(page, site: str) -> None:
    _open(page, site)
    key = page.evaluate("testCtx.store.get().view.markers.find(m => m.links?.length === 4).key")
    links = _sheet(page, "point", key).locator('[data-section="links"] a')
    expect(links).to_have_text(["Red Dead Wiki (1)", "Red Dead Wiki (2)", "Video on YouTube", "example.com"])
