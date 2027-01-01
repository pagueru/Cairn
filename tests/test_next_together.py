# ruff: noqa: F401, F811, INP001 (pytest fixtures; tests/ is not a package)
"""What only shows with the fronts of /next/ on one page."""

from typing import TYPE_CHECKING

from next_ui import frontier, open_next, page, site

if TYPE_CHECKING:
    from playwright.sync_api import Page


def test_back_to_the_list_only_from_a_sheet_the_list_opened(page: "Page", site: str) -> None:
    open_next(page, site)
    page.click('#filters [data-name="relics"]')
    page.click('#panel [data-open="check:relics/map-piece"]')
    page.wait_for_selector("#panel .sheet-back")
    page.click("#panel .sheet-back")
    assert page.inner_text("#panel h2") == "Relics"
    page.keyboard.press("Escape")
    page.click('#top nav button:has-text("Collection")')
    page.click('#screen-collection button:has-text("Lost ring")')
    page.wait_for_selector("#panel .panel-sheet h2")
    assert page.query_selector("#panel .sheet-back") is None
