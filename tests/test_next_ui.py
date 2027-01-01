# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
from __future__ import annotations

from typing import TYPE_CHECKING

from next_ui import frontier, open_next, page, site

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
