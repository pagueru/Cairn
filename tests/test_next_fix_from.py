# ruff: noqa: INP001, F811, RUF100 (tests/ is not a package; fixtures are imported)
"""Browser tests of side-mission details waiting for their own spoiler level in /next/."""

import json
from pathlib import Path

import pytest

# isort: split
from next_ui import frontier, page, site
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

PARTS = {"closed": "c2", "finished": "c2", "unknown": "done", "bad": 7, "open": "c1"}


@pytest.fixture
def side_jobs(frontier: Path) -> None:
    """Side jobs whose details wait for different levels."""
    mode = frontier / "frontier" / "main"
    items = [{"id": p, "name": f"Job {p}", "save": f"mission:{p}"} for p in PARTS]
    (mode / "checklists" / "favours.yaml").write_text(
        json.dumps(
            {
                "name": "Favours",
                "group": "Side jobs",
                "sections": [{"id": "all", "name": "Strangers", "items": items}],
            }
        )
    )
    (mode / "places.local.json").write_text(
        json.dumps(
            {
                f"favours/{p}": {"lat": -300, "lng": 400, "giver": "Ann", "from": level}
                for p, level in PARTS.items()
            }
        )
    )
    (mode / "unlocks.local.json").write_text(
        json.dumps(
            {
                "missions": {
                    f"favours/{p}": {"given": ["Hat"], "from": level} for p, level in PARTS.items()
                }
            }
        )
    )


def _details(page: "sync_api.Page", part: str, shown: int) -> None:
    sheet = _sheet(page, "entry", f"check:favours/{part}")
    expect(sheet.locator("h2")).to_have_text(f"Job {part}")
    for name in ("place", "unlocks"):
        expect(sheet.locator(f'[data-section="{name}"]')).to_have_count(shown)
    expect(sheet.get_by_text("Given by: Ann")).to_have_count(shown)


@pytest.mark.usefixtures("side_jobs")
def test_details_wait_for_their_level_or_for_the_mission(page: "sync_api.Page", site: str) -> None:
    """Details show from their level on, or once the mission is done."""
    _open(page, site)
    page.wait_for_function("() => testCtx.store.get().places && testCtx.store.get().unlocks")
    page.evaluate("testCtx.markDone('check:favours/finished', true)")
    page.wait_for_function("() => testCtx.store.get().found.has('check:favours/finished')")
    _details(page, "open", 1)
    _details(page, "finished", 1)
    for part in ("closed", "unknown", "bad"):
        _details(page, part, 0)
    page.evaluate("testCtx.setReveal('c2')")
    _details(page, "closed", 1)
    _details(page, "unknown", 0)
    _details(page, "bad", 0)
