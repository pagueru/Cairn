# ruff: noqa: INP001, RUF100 (tests/ is not a package; seen only from outside it)
"""A guide sentence that names a later part of the story waits until that part is revealed."""

import hashlib
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# isort: split
from cairn import unlocks
from cairn.app import create_app

# isort: split
from next_ui import frontier, page, site
from test_next_panel import _open, _sheet, extras

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

# Named here so that pytest finds them in this module.
FIXTURES = (frontier, page, site, extras)
BASE = "/api/games/frontier/modes/main"
LATER = "Later in the story."
GUIDE = {
    "unlock": ["Have the hat.", "Finish the late job."],
    "places": ["Late town."],
    "how": "Ask around. Then wait for the late job.",
    "available": "From the late job on.",
    "missable": "Gone after the raid.",
}
# The level of each sentence, in order; None names nothing ahead.
LEVELS = {
    "unlock": [None, "c2"],
    "places": ["c2"],
    "how": [None, "c2"],
    "available": ["c2"],
    "missable": ["c1"],
}


def _units(value: object) -> list[str]:
    return value if isinstance(value, list) else re.split(r"(?<=\.)\s+", value)


def _mark(text: str) -> str:
    return hashlib.sha1(text.encode(), usedforsecurity=False).hexdigest()[:10]


@pytest.fixture
def levelled(extras: None, frontier: Path) -> Path:  # noqa: ARG001 (order of writing)
    """Give the map piece a guide and the level of each of its sentences."""
    mode = frontier / "frontier" / "main"
    guide = mode / "checklists" / "relics.guide.local.json"
    guide.write_text(json.dumps({"items": {"map-piece": GUIDE}}), encoding="utf-8")
    rows = {
        field: [
            [_mark(text), level] for text, level in zip(_units(GUIDE[field]), levels, strict=True)
        ]
        for field, levels in LEVELS.items()
    }
    table = {"guide_levels": {"relics/map-piece": rows}}
    (mode / unlocks.FILE).write_text(json.dumps(table), encoding="utf-8")
    return guide


def _reveal(frontier: Path, tmp_path: Path) -> dict:
    client = TestClient(create_app(frontier, tmp_path / "levels.db"))
    return client.get(f"{BASE}/guides").json()["items"]["relics/map-piece"]


@pytest.mark.usefixtures("levelled")
def test_the_server_gives_each_sentence_its_level(frontier: Path, tmp_path: Path) -> None:
    """Only fields that wait are listed, and the texts stay as they were."""
    entry = _reveal(frontier, tmp_path)
    assert entry["how"] == GUIDE["how"]
    assert entry["gated"]["how"] == [["Ask around.", None], ["Then wait for the late job.", "c2"]]


def test_an_edited_text_waits_for_the_last_level(
    levelled: Path, frontier: Path, tmp_path: Path
) -> None:
    """A sentence changed since it was levelled is not trusted."""
    levelled.write_text(
        json.dumps({"items": {"map-piece": {"how": "Ask around. A new sentence."}}}),
        encoding="utf-8",
    )
    assert _reveal(frontier, tmp_path)["gated"]["how"] == [
        ["Ask around.", None],
        ["A new sentence.", "c2"],
    ]


@pytest.mark.usefixtures("levelled")
def test_a_later_sentence_waits_and_the_section_says_so_once(
    page: "sync_api.Page", site: str
) -> None:
    """At chapter 1 the late sentences are gone, one line per section in their place."""
    page.request.put(f"{site}{BASE}/settings", data={"reveal": "c1"})
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    how, needs, when = (
        sheet.locator(f'[data-section="{name}"]') for name in ("how", "needs", "when")
    )
    expect(how).to_contain_text("Ask around.")
    expect(needs.locator("li")).to_have_text(["Have the hat."])
    expect(when).to_contain_text("Gone after the raid.")
    for block in (how, needs, when):
        expect(block.get_by_text(LATER)).to_have_count(1)
    for hidden in ("late job", "Late town"):
        expect(sheet).not_to_contain_text(hidden)
    expect(when.locator("h4")).to_have_text(["Can be missed"])


@pytest.mark.parametrize("how", ["reveal", "done"])
@pytest.mark.usefixtures("levelled")
def test_the_whole_text_returns(page: "sync_api.Page", site: str, how: str) -> None:
    """With the chapter revealed, or the thing done."""
    if how == "reveal":
        page.request.put(f"{site}{BASE}/settings", data={"reveal": "c2"})
    else:
        page.request.put(f"{site}{BASE}/settings", data={"reveal": "c1"})
        page.request.put(
            f"{site}{BASE}/progress", data={"item": "check:relics/map-piece", "done": True}
        )
    _open(page, site)
    sheet = _sheet(page, "entry", "check:relics/map-piece")
    for text in (
        "Then wait for the late job.",
        "Finish the late job.",
        "Late town.",
        "From the late job on.",
    ):
        expect(sheet).to_contain_text(text)
    expect(sheet).not_to_contain_text(LATER)
