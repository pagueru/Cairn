# ruff: noqa: INP001, F811, RUF100 (tests/ is not a package; fixtures are imported)
"""Browser tests of the /next/ screens in a small window: names and the notice cover nothing."""

from pathlib import Path

import pytest
import yaml

# isort: split
from next_ui import frontier, open_next, page, site

sync_api = pytest.importorskip("playwright.sync_api")
expect = sync_api.expect

BASE = "/api/games/frontier/modes/main"
NAME_MIN = 100  # px a name keeps beside a long category
# Text boxes that cross inside one row of any list.
OVERLAPS = """() => {
  const out = [];
  const rows = document.querySelectorAll('#stage :is(.now-row, .col-row, .col-goal)');
  for (const row of rows) {
    if (!row.checkVisibility()) continue;
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), texts = [];
    while (walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walk.currentNode);
      texts.push([walk.currentNode.data, [...range.getClientRects()]]);
    }
    texts.forEach(([a, boxes], i) => texts.slice(i + 1).forEach(([b, others]) => {
      if (boxes.some((p) => others.some((q) =>
        Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 &&
        Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 4))) out.push([a, b]);
    }));
  }
  return out;
}"""
# Controls whose visible part (clipped by what scrolls around them) is under the notice.
COVERED = """() => {
  const notice = document.querySelector('#notice'), n = notice.getBoundingClientRect(), out = [];
  const controls = 'button, a[href], input, select, textarea, summary, [role=switch]';
  for (const node of document.querySelectorAll(controls)) {
    if (!node.checkVisibility() || notice.contains(node)) continue;
    let { left, top, right, bottom } = node.getBoundingClientRect();
    for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) {
      if (getComputedStyle(up).overflow === 'visible') continue;
      const box = up.getBoundingClientRect();
      left = Math.max(left, box.left); top = Math.max(top, box.top);
      right = Math.min(right, box.right); bottom = Math.min(bottom, box.bottom);
    }
    const x = Math.min(right, n.right) - Math.max(left, n.left);
    const y = Math.min(bottom, n.bottom) - Math.max(top, n.top);
    // A dialog makes the page behind it inert.
    const modal = document.querySelector('dialog[open]');
    if (x > 1 && y > 1 && (!modal || modal.contains(node))) out.push(node.outerHTML.slice(0, 90));
  }
  return out;
}"""
NOTIFY = """() => import('/next/js/dom.js').then((m) => m.notify(
  'Could not save: your sign-in has expired. Reload the page to sign in again.'))"""


@pytest.fixture
def long_names(frontier: Path) -> None:
    """A thing with a short name in a list and a section with very long ones."""
    mode = frontier / "frontier" / "main"
    data = {
        "name": "Side missions of people nobody in the county has ever heard of",
        "sections": [
            {
                "id": "s",
                "name": "Side missions of strangers met on the road at night",
                "items": [
                    {"id": "billy", "name": "Billy Midnight"},
                    {"id": "word", "name": "Extraordinarily" * 6},
                    {"id": "other", "name": "Another stranger"},
                ],
            }
        ],
    }
    (mode / "checklists" / "strangers.yaml").write_text(yaml.safe_dump(data))


@pytest.mark.usefixtures("long_names")
def test_names_never_cross_what_is_beside_them(page: "sync_api.Page", site: str) -> None:
    """Now, the history and the collection, with the sheet closed and open."""
    page.set_viewport_size({"width": 1100, "height": 700})
    for item in ("check:strangers/billy", "check:strangers/word"):
        assert page.request.put(f"{site}{BASE}/progress", data={"item": item, "done": True}).ok
    open_next(page, site)
    for screen in ("Now", "History", "Collection"):
        if screen == "History":
            page.get_by_role("button", name="See the history").click()
        else:
            page.get_by_role("button", name=screen, exact=True).click()
        root = page.locator(f"#screen-{screen.lower()}")
        if screen == "Collection":
            root.locator('[data-goal="list:strangers"]').click()
            root.get_by_role("button", name="All", exact=True).click()
            row = root.locator(".col-open").first
        else:
            row = root.locator('.now-row[data-key="check:strangers/billy"]')
        expect(row).to_be_visible()
        assert page.evaluate(OVERLAPS) == [], screen
        row.click()
        expect(page.locator("#panel")).to_be_visible()
        assert page.evaluate(OVERLAPS) == [], f"{screen} with the sheet"
        if screen != "Collection":
            # The name keeps room to be read: its words are not cut into pieces.
            assert row.locator(":scope > span").nth(1).bounding_box()["width"] > NAME_MIN, screen
        page.locator("#panel .close").click()


@pytest.mark.parametrize("size", [(1440, 900), (1100, 700)])
def test_the_notice_covers_no_control(
    page: "sync_api.Page", site: str, size: tuple[int, int]
) -> None:
    """Every screen, with and without the sheet, and inside a dialog."""
    page.set_viewport_size({"width": size[0], "height": size[1]})

    def expose(route: "sync_api.Route") -> None:
        answer = route.fetch()
        mark = "  for (const [selector, mount] of fronts)"
        body = answer.text().replace(mark, "  window.testCtx = ctx;\n" + mark)
        route.fulfill(response=answer, body=body)

    page.route("**/next/js/main.js*", expose)
    open_next(page, site)
    notice = page.get_by_role("status").filter(has_text="Could not save")

    def check(where: str) -> None:
        page.evaluate(NOTIFY)
        expect(notice).to_be_in_viewport(ratio=1)
        assert page.evaluate(COVERED) == [], where

    for screen in ("Map", "Now", "Collection", "Bag"):
        tab = page.get_by_role("button", name=screen, exact=True)
        if not tab.count():
            continue
        tab.click()
        check(screen)
        page.evaluate("testCtx.openPanel({ type: 'entry', key: 'check:relics/old-coin' })")
        expect(page.locator("#panel")).to_be_visible()
        check(f"{screen} with the sheet")
        page.evaluate("testCtx.closePanel()")
    page.get_by_role("button", name="Settings").click()
    check("settings")
