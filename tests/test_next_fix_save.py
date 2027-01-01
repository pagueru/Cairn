# ruff: noqa: INP001, F811 (tests/ is not a package; fixtures are imported)
"""Browser tests of what /next/ says when a request cannot reach the server."""

import json
import socket
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from fastapi.responses import RedirectResponse
from next_ui import frontier, open_next, page  # noqa: F401
from test_next_panel import _open, _sheet, extras  # noqa: F401

from cairn.app import create_app

sync_api = pytest.importorskip("playwright.sync_api")
uvicorn = pytest.importorskip("uvicorn")
expect = sync_api.expect


class _Login(BaseHTTPRequestHandler):
    """The login page of another origin, sending no CORS header."""

    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<h1>Log in</h1>")

    def log_message(self, *args) -> None:
        pass


@pytest.fixture
def gate() -> dict:
    return {"expired": False}


@pytest.fixture
def site(tmp_path: Path, frontier: Path, gate: dict) -> Iterator[str]:
    login = ThreadingHTTPServer(("127.0.0.1", 0), _Login)
    threading.Thread(target=login.serve_forever, daemon=True).start()
    app = create_app(frontier, tmp_path / "cairn.db")

    @app.middleware("http")
    async def access(request, call_next):
        if gate["expired"] and request.url.path.startswith("/api/"):
            return RedirectResponse(f"http://127.0.0.1:{login.server_port}/login", 302)
        return await call_next(request)

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not server.started:
        assert thread.is_alive() and time.monotonic() < deadline
        time.sleep(0.01)
    yield f"http://127.0.0.1:{sock.getsockname()[1]}"
    server.should_exit = True
    thread.join(10)
    sock.close()
    login.shutdown()
    login.server_close()


def _mark(page):
    _open(page, page.site)
    sheet = _sheet(page, "entry", "check:relics/lost-ring")
    return sheet.get_by_role("button", name="Mark as done")


@pytest.mark.parametrize(
    ("case", "text"),
    [("login", "Your login has expired"), ("server", "The server is not answering"),
     ("proxy", "The server is not answering"), ("offline", "This device is offline"),
     ("page", "Your login has expired")],
)
def test_a_mark_that_cannot_be_sent_says_why(page, site: str, gate: dict, case: str, text: str) -> None:
    page.site = site
    button = _mark(page)
    loads = []
    page.on("load", lambda _: loads.append(1))
    if case == "login":
        gate["expired"] = True
    elif case == "server":
        page.route("**/api/**", lambda route: route.abort("connectionrefused"))
    elif case == "proxy":
        page.route("**/api/**", lambda route: route.fulfill(status=502, content_type="text/html", body="bad gateway"))
    elif case == "page":
        page.route("**/api/**", lambda route: route.fulfill(content_type="text/html", body="<h1>Log in</h1>"))
    else:
        page.context.set_offline(True)
    button.click()
    warning = page.locator("#connection")
    expect(warning).to_contain_text(text)
    expect(warning.get_by_role("button", name="Reload page")).to_have_count(1 if text.startswith("Your") else 0)
    expect(button).to_be_visible()  # still offered: the mark did not stick
    assert not loads


def test_the_reload_button_reloads_and_a_good_request_clears_the_warning(page, site: str, gate: dict) -> None:
    page.site = site
    button = _mark(page)
    gate["expired"] = True
    button.click()
    expect(page.locator("#connection")).to_be_visible()
    gate["expired"] = False
    with page.expect_navigation():
        page.get_by_role("button", name="Reload page").click()
    open_next(page, site)
    expect(page.locator("#connection")).to_have_count(0)


def test_a_restore_with_an_expired_login_says_so_inside_the_dialog(page, site: str, gate: dict) -> None:
    open_next(page, site)
    page.get_by_role("button", name="Settings").click()
    gate["expired"] = True
    page.locator("[accept*=json]").set_input_files(
        files=[{"name": "b.json", "mimeType": "application/json", "buffer": b"{}"}])
    dialog = page.locator("#settings-dialog")
    expect(dialog.locator("#connection")).to_contain_text("Your login has expired")
    expect(dialog).to_contain_text("Restore failed")


@pytest.mark.parametrize(
    ("counts", "text"),
    [({"pelt": 1}, "Updated 1 delivered count."), ({"pelt": 1, "hide": 2}, "Updated 2 delivered counts.")],
)
def test_a_restore_that_only_raises_deliveries_says_so(page, site: str, counts: dict, text: str) -> None:
    backup = {"cairn_backup": 1, "done": [], "settings": [
        {"game": "frontier", "mode": "main", "key": "delivered", "value": json.dumps({"check:relics/map-piece": counts})}]}
    file = {"name": "b.json", "mimeType": "application/json", "buffer": json.dumps(backup).encode()}
    open_next(page, site)
    page.get_by_role("button", name="Settings").click()
    dialog = page.locator("#settings-dialog")
    page.locator("[accept*=json]").set_input_files(files=[file])
    expect(dialog).to_contain_text(text)
    page.locator("[accept*=json]").set_input_files(files=[file])
    expect(dialog).to_contain_text("Nothing new")
