# ruff: noqa: INP001 (tests/ is not a package)
"""Browser-test fixtures for the web UI. Importing it skips the module without the `ui` group."""

import json
import socket
import struct
import threading
import time
import zlib
from collections.abc import Iterator
from pathlib import Path

import pytest
import uvicorn
from cairn.app import create_app
from test_cairn import write_game

sync_api = pytest.importorskip("playwright.sync_api")

WIDTH, HEIGHT = 800, 600

# Image maps place points as [-y, x] in pixels.
GAME = {
    "format": 1,
    "id": "frontier",
    "name": "Frontier",
    "maps": [
        {
            "id": "plains",
            "name": "Plains",
            "image": {"url": "maps/plains.png", "width": WIDTH, "height": HEIGHT},
        },
    ],
}

MODE = {
    "id": "main",
    "name": "Main",
    "spoilers": {
        "label": "Chapter",
        "levels": [{"id": "c1", "name": "Chapter 1"}, {"id": "c2", "name": "Chapter 2"}],
    },
    "spoiler_areas": [
        {
            "map": "plains",
            "spoiler": "c2",
            "polygon": [[-500, 600], [-500, 800], [-600, 800], [-600, 600]],
        },
    ],
    "categories": [
        {"id": "bones", "name": "Bones", "icon": "bone", "description": "Old bones in the dust."},
        {"id": "shops", "name": "Shops", "tracked": False, "shown": False},
        {"id": "towns", "name": "Towns", "tracked": False},
        {"id": "relics", "name": "Relics", "tracked": False},
    ],
}


def _pins(*pins: tuple[str, str, int, int]) -> list[dict]:
    return [{"id": pin_id, "name": name, "pos": [lat, lng]} for pin_id, name, lat, lng in pins]


MARKERS = {
    "bones": _pins(
        # The first three sit within 20 px of each other.
        ("rib", "Rib", -100, 100),
        ("skull", "Skull", -105, 110),
        ("jaw", "Jaw", -112, 104),
        ("femur", "Femur", -300, 400),
        ("hidden-bone", "Hidden bone", -550, 700),
    ),
    "shops": _pins(
        ("general-store", "General store", -200, 200),
        ("gunsmith", "Gunsmith", -220, 600),
    ),
    "towns": _pins(("dustwater", "Dustwater", -250, 300)),
    "relics": _pins(("old-coin", "Old coin", -400, 150), ("lost-ring", "Lost ring", -420, 500)),
}

RELICS = {
    "name": "Relics",
    "markers": "relics",
    "sections": [
        {
            "id": "first",
            "name": "First finds",
            "items": [
                {"id": "old-coin", "name": "Old coin"},
                {"id": "lost-ring", "name": "Lost ring"},
                {"id": "map-piece", "name": "Map piece"},
            ],
        },
        {
            "id": "later",
            "name": "Later finds",
            "spoiler": "c2",
            "items": [
                {"id": "secret-relic", "name": "Secret relic"},
            ],
        },
    ],
}


def _png(width: int, height: int) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(kind + data))
        return struct.pack(">I", len(data)) + kind + data + crc

    rows = (b"\x00" + b"\x40\x50\x40" * width) * height
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
    )


@pytest.fixture
def frontier(tmp_path: Path) -> Path:
    """A packs folder holding the one test game."""
    packs = tmp_path / "packs"
    checklists = {"main": {"relics": RELICS}}
    game = write_game(packs, game=GAME, modes={"main": (MODE, MARKERS)}, checklists=checklists)
    (game / "assets" / "maps").mkdir(parents=True)
    (game / "assets" / "maps" / "plains.png").write_bytes(_png(WIDTH, HEIGHT))
    (game / "main" / "i18n").mkdir()
    translation = {"category:bones": {"name": "Ossos"}}
    (game / "main" / "i18n" / "pt-BR.json").write_text(json.dumps(translation))
    return packs


@pytest.fixture
def site(tmp_path: Path, frontier: Path) -> Iterator[str]:
    """Base URL of a real server on a free port."""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    app = create_app(frontier, tmp_path / "cairn.db")
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert thread.is_alive(), "test server died"
        assert time.monotonic() < deadline, "test server did not start"
        time.sleep(0.01)
    yield f"http://127.0.0.1:{sock.getsockname()[1]}"
    server.should_exit = True
    thread.join(10)
    sock.close()


@pytest.fixture
def page() -> Iterator["sync_api.Page"]:
    """Desktop Chromium tab that fails the test on an uncaught page error."""
    errors = []
    with sync_api.sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        # The service worker would take requests away from page.route().
        context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="en-US",
                                      service_workers="block")
        tab = context.new_page()
        tab.on("pageerror", lambda error: errors.append(str(error)))
        yield tab
        browser.close()
    assert not errors, f"page errors: {errors}"


def open_next(page: "sync_api.Page", site: str, path: str = "/") -> None:
    """Open the new UI and wait until main.js has built it."""
    page.goto(site + path)
    page.wait_for_selector('html[data-ready="true"]')
