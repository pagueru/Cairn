# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
from __future__ import annotations

from typing import TYPE_CHECKING

from next_ui import frontier, open_next, page, site
from playwright.sync_api import expect

if TYPE_CHECKING:
    from playwright.sync_api import Page

PINS = 10


def test_page_opens_without_errors(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    assert page.title() == "Cairn"


def test_server_loads_the_test_pack(page: Page, site: str) -> None:  # noqa: F811
    mode = page.request.get(f"{site}/api/games/frontier/modes/main").json()
    assert len(mode["markers"]) == PINS
    assert [m["name"] for m in mode["markers"] if m.get("spoiler") == "c2"] == ["Hidden bone"]
    assert page.request.get(site + mode["maps"][0]["url"]).ok


def test_shows_progress_from_the_server(page: Page, site: str) -> None:  # noqa: F811
    api = f"{site}/api/games/frontier/modes/main/progress"
    assert page.request.put(api, data={"item": "marker:bones/rib", "done": True}).ok
    total = page.request.get(api).json()["summary"]["total"]
    open_next(page, site)
    expect(page.locator("#progress")).to_have_text(f"1 of {total} ({100 // total}%)")
