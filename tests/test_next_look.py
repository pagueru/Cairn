# ruff: noqa: INP001, D100, D103, E501, F811, PLR2004 (tests/ is not a package; JS inline; fixtures)
from __future__ import annotations

import base64
import struct
import zlib
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from next_ui import frontier, open_next, page, site

if TYPE_CHECKING:
    from playwright.sync_api import Page

LEGACY = Path(__file__).resolve().parent.parent / "web" / "next" / "js" / "legacy.js"
HERO = "https://hero.test/library_hero.png"

MOUNT = """async () => {
  const { createStore } = await import("/next/js/store.js");
  const { mount } = await import("/next/js/header.js");
  const store = createStore({
    screen: "map", language: "en", summary: { done: 3, total: 10 },
    screens: [{ id: "map", label: "Map" }, { id: "now", label: "Now" }],
    save: { last_import: { at: "2026-12-30T18:00:00Z" } },
  });
  const went = [];
  const root = document.querySelector("#top");
  root.replaceChildren();
  mount(root, { store, go: (screen) => { went.push(screen); store.set({ screen }); } });
  window.probe = { store, went };
}"""

# Lightest pixel behind each text, read from a screenshot taken without the text.
CONTRAST = """async ({ shot, boxes }) => {
  const img = new Image();
  img.src = "data:image/png;base64," + shot;
  await img.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
  const draw = canvas.getContext("2d");
  draw.drawImage(img, 0, 0);
  const lum = (r, g, b) => [r, g, b].map((v) => v / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  return boxes.map(({ text, colour, x, y, w, h }) => {
    const data = draw.getImageData(x, y, w, h).data;
    let behind = 0;
    for (let i = 0; i < data.length; i += 4) behind = Math.max(behind, lum(data[i], data[i + 1], data[i + 2]));
    const [hi, lo] = [lum(...colour.match(/[\\d.]+/g).slice(0, 3).map(Number)), behind].sort((a, b) => b - a);
    return [text, (hi + 0.05) / (lo + 0.05)];
  });
}"""

BOXES = """() => [...document.querySelectorAll("#top *")]
  .filter((node) => [...node.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()))
  .map((node) => {
    const r = node.getBoundingClientRect();
    return { text: node.textContent, colour: getComputedStyle(node).color,
      x: Math.floor(r.x), y: Math.floor(r.y), w: Math.ceil(r.width), h: Math.ceil(r.height) };
  }).filter((box) => box.w && box.h)"""


def _white_png() -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    head = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    body = zlib.compress(b"\x00\xff\xff\xff")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", body) + chunk(b"IEND", b"")


def _open(page: Page, site: str) -> None:
    # legacy.js comes from another front; until it is here, the probe stands in for it.
    if not LEGACY.exists():
        page.route(
            "**/next/js/legacy.js",
            lambda route: route.fulfill(
                content_type="text/javascript", body="export const t = globalThis.t;"
            ),
        )
    open_next(page, site)
    page.evaluate(MOUNT)


def test_header_is_42px_and_columns_have_their_width(page: Page, site: str) -> None:
    _open(page, site)
    page.evaluate("() => { document.querySelector('#panel').hidden = false; }")
    assert page.locator("#top").bounding_box()["height"] == 42
    assert page.locator("#filters").bounding_box()["width"] == 304
    assert page.locator("#panel").bounding_box()["width"] == 372
    assert page.locator("#map").bounding_box()["height"] == 900 - 42


def test_header_shows_state_and_has_no_dead_controls(page: Page, site: str) -> None:
    _open(page, site)
    assert page.locator("#progress").inner_text() == "3 of 10 (30%)"
    assert "2026" in page.locator("#save-status").inner_text()
    assert page.locator("#top [aria-current=page]").inner_text() == "Map"
    assert page.locator("#search-slot, #settings-slot").count() == 2
    page.get_by_role("button", name="Now").click()
    assert page.evaluate("window.probe.went") == ["now"]
    assert page.locator("#top [aria-current=page]").inner_text() == "Now"
    page.evaluate(
        "window.probe.store.set({ summary: { done: 4, total: 10 }, save: { last_import: null } })"
    )
    assert page.locator("#progress").inner_text() == "4 of 10 (40%)"
    assert page.locator("#save-status").inner_text() == ""
    link = page.get_by_role("link", name="Current interface")
    assert link.get_attribute("href") == "/"
    assert page.request.get(site + "/").ok


@pytest.mark.parametrize("accent", ["#e05a4e", "#ffffff"])
def test_game_header_is_readable_over_a_white_picture(page: Page, site: str, accent: str) -> None:
    page.route(HERO, lambda route: route.fulfill(content_type="image/png", body=_white_png()))
    _open(page, site)
    with page.expect_response(HERO):
        page.evaluate(
            """([hero, accent]) => {
              const root = document.documentElement;
              root.dataset.look = "game";
              root.style.setProperty("--accent", accent);
              root.style.setProperty("--hero", `url("${hero}")`);
            }""",
            [HERO, accent],
        )
    boxes = page.evaluate(BOXES)
    hide = "#top *{color:transparent!important;border-color:transparent!important;text-decoration:none!important}"
    page.add_style_tag(content=hide)
    shot = base64.b64encode(page.screenshot()).decode()
    ratios = page.evaluate(CONTRAST, {"shot": shot, "boxes": boxes})
    assert len(ratios) >= 6
    assert [pair for pair in ratios if pair[1] < 4.5] == []


def test_900px_has_no_horizontal_scroll(page: Page, site: str) -> None:
    page.set_viewport_size({"width": 900, "height": 700})
    _open(page, site)
    page.evaluate("() => { document.querySelector('#panel').hidden = false; }")
    assert page.evaluate("document.documentElement.scrollWidth") == 900
    assert page.evaluate(
        "[...document.querySelectorAll('#top, #stage')].every((n) => n.scrollWidth <= 900)"
    )


def test_font_is_served_by_cairn(page: Page, site: str) -> None:
    _open(page, site)
    loaded = page.evaluate(
        "async () => (await document.fonts.load('400 15px \"Atkinson Hyperlegible Next\"')).length",
    )
    assert loaded == 1
    urls = page.evaluate("performance.getEntriesByType('resource').map((e) => e.name)")
    assert f"{site}/next/fonts/atkinson-next.ttf" in urls
