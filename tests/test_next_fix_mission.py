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


@pytest.fixture
def jobs(frontier: Path) -> None:
    lists = frontier / "frontier" / "main" / "checklists"
    ride = {"id": "ride", "name": "Ride out", "save": "mission:a1"}
    later = {"id": "later", "name": "Later ride", "save": "mission:a2"}
    (lists / "jobs.yaml").write_text(json.dumps({"name": "Jobs", "group": "Main story", "sections": [
        {"id": "one", "name": "Chapter 1: Snow", "spoiler": "c1", "items": [ride]},
        {"id": "two", "name": "Chapter 2: Mud", "spoiler": "c2", "items": [later]},
    ]}))
    (lists / "favours.yaml").write_text(json.dumps({"name": "Favours", "group": "Side jobs", "sections": [
        {"id": "all", "name": "Strangers", "items": [{"id": "help", "name": "A hand", "save": "mission:b1"}]},
    ]}))


def test_a_mission_says_its_chapter_and_type(jobs, page, site: str) -> None:
    _open(page, site)
    about = _sheet(page, "entry", "check:jobs/ride").locator('[data-section="mission"]')
    expect(about.locator("p")).to_have_text(["Chapter 1: Snow", "Type: Main story"])
    about = _sheet(page, "entry", "check:favours/help").locator('[data-section="mission"]')
    expect(about.locator("p")).to_have_text(["Type: Side jobs"])
    sheet = _sheet(page, "entry", "check:relics/lost-ring")
    expect(sheet.locator("h2")).to_have_text("Lost ring")
    expect(sheet.locator('[data-section="mission"]')).to_have_count(0)
    assert "Chapter 2: Mud" not in page.locator("body").inner_text()
