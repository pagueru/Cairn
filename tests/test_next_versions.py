"""A CDN that keeps .js and .css for hours must not mix old files into a new page."""

from __future__ import annotations

import shutil
import socket
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from next_ui import frontier, open_next, page  # noqa: F401
from test_cairn import write_game  # noqa: F401

uvicorn = pytest.importorskip("uvicorn")
from cairn.app import create_app  # noqa: E402

WEB = Path(__file__).resolve().parent.parent / "web"


@pytest.fixture
def cached_site(tmp_path: Path, frontier: Path, monkeypatch: pytest.MonkeyPatch):  # noqa: F811
    """A server on a copy of web/ that answers .js and .css the way Cloudflare passes them on."""
    web = tmp_path / "web"
    shutil.copytree(WEB, web)
    monkeypatch.setenv("CAIRN_WEB_DIR", str(web))
    app = create_app(frontier, tmp_path / "cairn.db")

    @app.middleware("http")
    async def keep(request, call_next):
        response = await call_next(request)
        if request.url.path.endswith((".js", ".css")):
            response.headers["Cache-Control"] = "max-age=14400"
        return response

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert thread.is_alive() and time.monotonic() < deadline
        time.sleep(0.01)
    yield f"http://127.0.0.1:{sock.getsockname()[1]}", web
    server.should_exit = True
    thread.join(10)
    sock.close()


def test_every_file_is_versioned_loaded_once_and_renewed(page, cached_site) -> None:  # noqa: F811
    site, web = cached_site
    seen: list[str] = []
    page.on("request", lambda request: seen.append(request.url))

    def ui_requests() -> list:
        return [u for u in map(urlsplit, seen) if u.path.startswith(("/next/js/", "/next/css/"))]

    def load() -> set[str]:
        seen.clear()
        open_next(page, site)
        page.wait_for_load_state("networkidle")
        urls = ui_requests()
        assert urls and all(u.query.startswith("v=") for u in urls), [u.geturl() for u in urls]
        paths = [u.path for u in urls]
        assert len(paths) == len(set(paths)), sorted(paths)
        return {u.query for u in urls}

    first = load()
    # dom.js is only reached through other modules' relative imports.
    module = web / "next" / "js" / "dom.js"
    module.write_text(module.read_text(encoding="utf-8") + "\nwindow.renewed = true;\n", encoding="utf-8")
    assert load() != first
    assert page.evaluate("window.renewed")
