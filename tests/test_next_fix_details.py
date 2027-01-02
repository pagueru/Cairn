# ruff: noqa: INP001, F811 (tests/ is not a package; fixtures are imported)
"""Browser tests of the details front: the connection warning covers no control."""

import pytest
from next_ui import frontier, open_next, page  # noqa: F401
from test_next_fix_save import gate, site  # noqa: F401
from test_next_panel import _open, _sheet, extras  # noqa: F401

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

# The visible controls whose box meets the warning's.
_COVERED = """() => {
  const warning = document.getElementById("connection");
  const a = warning.getBoundingClientRect();
  const root = document.querySelector("dialog[open]") || document;
  return [...root.querySelectorAll("button, a[href], input, select, summary, [tabindex]")]
    .filter((e) => !warning.contains(e) && e.checkVisibility({ visibilityProperty: true }))
    .filter((e) => {
      const b = e.getBoundingClientRect();
      return b.width && b.height && b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top;
    })
    .map((e) => e.getAttribute("aria-label") || e.textContent.trim() || e.tagName);
}"""


def _expire(page, gate: dict) -> None:
    gate["expired"] = True
    page.evaluate("() => import('/next/js/api.js').then((m) => m.send('/api/config')).catch(() => {})")
    expect(page.locator("#connection")).to_be_visible()


@pytest.mark.parametrize("size", [(1440, 900), (1100, 700)])
def test_the_warning_covers_no_control(page, site: str, gate: dict, size: tuple[int, int]) -> None:
    page.set_viewport_size({"width": size[0], "height": size[1]})
    _open(page, site)
    _expire(page, gate)
    reload = page.get_by_role("button", name="Reload page")
    screens = page.locator("#top nav button")
    for sheet in (False, True):
        for i in range(screens.count()):
            screens.nth(i).click()
            if sheet:
                _sheet(page, "entry", "check:relics/lost-ring")
                expect(page.locator(".panel-sheet")).to_be_visible()
            expect(reload).to_be_in_viewport()
            assert page.evaluate(_COVERED) == [], (screens.nth(i).inner_text(), sheet)
    # The keyboard reaches the button, going on from the header.
    page.locator("#top button:visible").last.focus()
    page.keyboard.press("Tab")
    expect(reload).to_be_focused()


def test_the_warning_covers_no_control_in_a_dialog_and_moves_to_the_page(page, site: str, gate: dict) -> None:
    page.set_viewport_size({"width": 1100, "height": 700})
    open_next(page, site)
    page.get_by_role("button", name="Settings").click()
    _expire(page, gate)
    expect(page.locator("#settings-dialog #connection")).to_be_in_viewport()
    assert page.evaluate(_COVERED) == []
    page.keyboard.press("Escape")
    expect(page.locator("body > #connection")).to_be_visible()
    assert page.evaluate(_COVERED) == []
