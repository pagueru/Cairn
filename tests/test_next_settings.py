# ruff: noqa: INP001, D100, D103 (tests/ is not a package; test names say it all)
from __future__ import annotations

import base64
import json
import re
from typing import TYPE_CHECKING

import pytest
import yaml
from next_ui import frontier as base_frontier
from next_ui import open_next, page, site
from playwright.sync_api import expect, sync_playwright
from test_cairn import make_rdr2_save

if TYPE_CHECKING:
    from pathlib import Path

    from playwright.sync_api import Page, Route

KEY = bytes(range(32))
SAVE = make_rdr2_save(KEY, {"aaa": 2})
PAYLOAD = {"name": "SRDR30000", "mimeType": "application/octet-stream", "buffer": SAVE}
MODE_API = "/api/games/frontier/modes/main"
SAVE_INPUT = "#save-dialog input[type=file]"


@pytest.fixture
def frontier(base_frontier: Path, monkeypatch: pytest.MonkeyPatch) -> Path:  # noqa: F811
    """The test game, also reading Red Dead Redemption 2 saves."""
    monkeypatch.setenv("CAIRN_RDR2_SAVE_KEY", KEY.hex())
    game = base_frontier / "frontier"
    meta = yaml.safe_load((game / "game.yaml").read_text())
    meta["platforms"] = {"save": {"format": "rdr2"}}
    (game / "game.yaml").write_text(yaml.safe_dump(meta))
    path = game / "main" / "checklists" / "relics.yaml"
    relics = yaml.safe_load(path.read_text())
    relics["sections"][0]["items"][2]["save"] = "mission:aaa"
    path.write_text(yaml.safe_dump(relics))
    return base_frontier


def progress(page: Page, site: str) -> dict:  # noqa: F811
    return page.request.get(f"{site}{MODE_API}/progress").json()


def open_settings(page: Page) -> None:  # noqa: F811
    page.get_by_role("button", name="Settings").click()
    expect(page.locator("#settings-dialog")).to_be_visible()


def open_save(page: Page) -> None:  # noqa: F811
    page.locator("#save-button").click()
    expect(page.locator("#save-dialog")).to_be_visible()


def accent(page: Page) -> str:  # noqa: F811
    script = "getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"
    return page.evaluate(script)


def test_theme_changes_at_once_and_is_shared(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    theme = page.get_by_label("Theme")
    expect(theme.locator("option").first).to_have_text("The game's colours")
    theme.select_option(label="Moss")
    assert accent(page) == "#a9c46c"
    assert page.evaluate("localStorage.getItem('cairn:theme')") == "moss"
    page.goto(site + "/")
    assert accent(page) == "#a9c46c"


def test_reveal_asks_first_then_opens(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    chapter = page.get_by_label("Revealed up to (Chapter)")
    expect(chapter).to_have_value("c1")
    page.once("dialog", lambda d: d.dismiss())
    chapter.select_option("c2")
    expect(chapter).to_have_value("c1")
    assert progress(page, site)["reveal"] == "c1"
    page.once("dialog", lambda d: d.accept())
    with page.expect_response(lambda r: r.url.endswith("/settings")):
        chapter.select_option("c2")
    assert progress(page, site)["reveal"] == "c2"
    expect(chapter).to_have_value("c2")


def test_closed_regions_switch(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    switch = page.get_by_role("switch", name="Hide regions not open yet")
    expect(switch).to_have_attribute("aria-checked", "true")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "false")
    stored = page.evaluate("localStorage.getItem('cairn:next:view')")
    assert json.loads(stored)["hideLater"] is False
    expect(page.get_by_label("Revealed up to (Chapter)")).to_have_value("c1")


def test_dialog_returns_focus(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    page.keyboard.press("Escape")
    expect(page.locator("#settings-dialog")).to_be_hidden()
    expect(page.get_by_role("button", name="Settings")).to_be_focused()


def test_upload_a_save(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_save(page)
    page.locator(SAVE_INPUT).set_input_files(PAYLOAD)
    dialog = page.locator("#save-dialog")
    expect(dialog).to_contain_text("1 done in the save, 1 newly ticked.")
    expect(page.locator("#save-status")).to_contain_text("Save of")
    expect(page.locator("#progress")).to_contain_text("1 of")


def test_save_panel_shows_the_last_reading(page: Page, site: str) -> None:  # noqa: F811
    assert page.request.post(f"{site}{MODE_API}/sync/save", data=SAVE).ok
    open_next(page, site)
    open_save(page)
    dialog = page.locator("#save-dialog")
    expect(dialog).to_contain_text("Last import")
    dialog.get_by_text("Show what was ticked (1)").click()
    expect(dialog.get_by_role("button", name="Map piece")).to_be_visible()
    page.locator(SAVE_INPUT).set_input_files({**PAYLOAD, "buffer": b"nonsense"})
    expect(dialog).to_contain_text("Import failed:")
    page.keyboard.press("Escape")
    expect(page.locator("#save-button .save-warning")).to_be_visible()
    expect(page.locator("#save-button")).to_be_focused()


def test_drop_a_save_anywhere(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    page.evaluate(
        """(data) => {
            const transfer = new DataTransfer();
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            transfer.items.add(new File([bytes], "SRDR30000"));
            for (const type of ["dragenter", "dragover", "drop"]) {
                const init = { dataTransfer: transfer, bubbles: true, cancelable: true };
                document.body.dispatchEvent(new DragEvent(type, init));
            }
        }""",
        base64.b64encode(SAVE).decode(),
    )
    expect(page.locator("#save-dialog")).to_contain_text("1 newly ticked.")


def test_remembered_save_offers_update_with(site: str, tmp_path: Path) -> None:  # noqa: F811
    with sync_playwright() as playwright:
        profile = tmp_path / "profile"
        context = playwright.chromium.launch_persistent_context(profile, locale="en-US")
        tab = context.new_page()
        errors = []
        tab.on("pageerror", lambda error: errors.append(str(error)))
        # The real picker can't be driven: hand out a real handle from the origin's own file system.
        tab.add_init_script(
            "window.showOpenFilePicker = async () => "
            "[await (await navigator.storage.getDirectory()).getFileHandle('SRDR30000')];"
        )
        open_next(tab, site)
        tab.evaluate(
            """async (data) => {
                const root = await navigator.storage.getDirectory();
                const handle = await root.getFileHandle("SRDR30000", { create: true });
                const out = await handle.createWritable();
                await out.write(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
                await out.close();
            }""",
            base64.b64encode(SAVE).decode(),
        )
        open_save(tab)
        tab.get_by_role("button", name="Upload save file…").click()
        expect(tab.get_by_role("button", name="Update from SRDR30000")).to_be_visible()
        tab.reload()
        tab.wait_for_selector('html[data-ready="true"]')
        open_save(tab)
        tab.get_by_role("button", name="Update from SRDR30000").click()
        expect(tab.locator("#save-dialog")).to_contain_text("Nothing new.")
        context.close()
    assert not errors


def test_backup_downloads_and_restores(page: Page, site: str, tmp_path: Path) -> None:  # noqa: F811
    api = f"{site}{MODE_API}/progress"
    assert page.request.put(api, data={"item": "marker:bones/rib", "done": True}).ok
    open_next(page, site)
    open_settings(page)
    with page.expect_download() as download:
        page.get_by_role("link", name="Download backup").click()
    backup = tmp_path / "backup.json"
    download.value.save_as(backup)
    assert page.request.delete(api).ok
    page.get_by_label("Backup file").set_input_files(backup)
    expect(page.locator("#settings-dialog")).to_contain_text("Restored 1 done entry")
    expect(page.locator("#progress")).to_contain_text("1 of")


def test_csv_link(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    link = page.get_by_role("link", name="Export this mode as a spreadsheet (CSV)")
    expect(link).to_have_attribute("href", f"{MODE_API}/export.csv")


def test_reset_asks_first(page: Page, site: str) -> None:  # noqa: F811
    api = f"{site}{MODE_API}/progress"
    assert page.request.put(api, data={"item": "marker:bones/rib", "done": True}).ok
    open_next(page, site)
    open_settings(page)
    reset = page.get_by_role("button", name="Reset progress")
    page.once("dialog", lambda d: d.dismiss())
    reset.click()
    assert progress(page, site)["done"]
    page.once("dialog", lambda d: d.accept())
    reset.click()
    expect(page.locator("#progress")).to_contain_text("0 of")
    assert not progress(page, site)["done"]


def test_steam_sync_reports_the_result(page: Page, site: str) -> None:  # noqa: F811
    def with_steam(route: Route, key: str, *, value: object) -> None:
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), key: value})

    on = {"available": True, "last_sync": None}
    page.route("**/api/config", lambda r: with_steam(r, "steam", value=True))
    page.route("**/main/progress", lambda r: with_steam(r, "steam", value=on))
    page.route("**/api/profile", lambda r: r.fulfill(json={"steam_id": "76561190000000000"}))
    page.route("**/sync/steam", lambda r: r.fulfill(json={"added": []}))
    open_next(page, site)
    open_settings(page)
    page.get_by_role("button", name="Sync now").click()
    expect(page.locator("#settings-dialog")).to_contain_text("Nothing new.")


def test_account_shows_email_and_sign_out(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    expect(page.get_by_role("link", name="Sign out")).to_be_hidden()
    page.set_extra_http_headers({"Cf-Access-Authenticated-User-Email": "ann@example.com"})
    open_next(page, site)
    open_settings(page)
    expect(page.locator("#settings-dialog")).to_contain_text("ann@example.com")
    sign_out = page.get_by_role("link", name="Sign out")
    expect(sign_out).to_have_attribute("href", "/cdn-cgi/access/logout")


def test_install_is_offered_when_the_browser_offers_it(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    assert page.locator('link[rel="manifest"]').get_attribute("href") == "/site.webmanifest"
    button = page.get_by_role("button", name=re.compile("Install Cairn"))
    expect(button).to_be_hidden()
    page.evaluate("""() => {
      const offer = new Event('beforeinstallprompt', { cancelable: true });
      offer.prompt = () => { window.prompted = true; };
      offer.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(offer);
    }""")
    button.click()
    expect(button).to_be_hidden()
    assert page.evaluate("window.prompted")


@pytest.mark.parametrize("width", [1100, 960])
def test_save_button_stays_in_a_narrow_window(page: Page, site: str, width: int) -> None:  # noqa: F811
    assert page.request.post(f"{site}{MODE_API}/sync/save", data=SAVE).ok
    page.set_viewport_size({"width": width, "height": 800})
    open_next(page, site)
    expect(page.locator("#save-button .save-label")).to_be_visible()
    expect(page.locator("#save-status")).to_be_hidden()
    open_save(page)


def test_a_failed_save_shows_over_the_dialog(page: Page, site: str) -> None:  # noqa: F811
    page.route("**/main/settings", lambda r: r.fulfill(status=500, json={"detail": "boom"}))
    open_next(page, site)
    open_settings(page)
    page.once("dialog", lambda d: d.accept())
    page.get_by_label("Revealed up to (Chapter)").select_option("c2")
    notice = page.locator("#settings-dialog #notice")
    expect(notice).to_have_text("Could not save: boom")
    notice.click(trial=True)


def test_steam_lists_what_it_ticked(page: Page, site: str) -> None:  # noqa: F811
    sync = {"at": "2027-01-01T10:00:00Z", "unlocked": 1, "added": 1}
    sync["ticked"] = ["check:relics/map-piece"]

    def with_steam(route: Route) -> None:
        response = route.fetch()
        steam = {"available": True, "last_sync": sync}
        route.fulfill(response=response, json={**response.json(), "steam": steam})

    def with_key(route: Route) -> None:
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "steam": True})

    page.route("**/api/config", with_key)
    page.route("**/main/progress", with_steam)
    open_next(page, site)
    open_settings(page)
    dialog = page.locator("#settings-dialog")
    dialog.get_by_text("Show what was ticked (1)").click()
    dialog.get_by_role("button", name="Map piece").click()
    expect(dialog).to_be_hidden()


def test_nothing_new_is_forgotten_after_a_reset(page: Page, site: str) -> None:  # noqa: F811
    assert page.request.post(f"{site}{MODE_API}/sync/save", data=SAVE).ok
    open_next(page, site)
    open_save(page)
    page.locator(SAVE_INPUT).set_input_files(PAYLOAD)
    expect(page.locator("#save-dialog")).to_contain_text("Nothing new.")
    page.keyboard.press("Escape")
    open_settings(page)
    page.once("dialog", lambda d: d.accept())
    page.get_by_role("button", name="Reset progress").click()
    expect(page.locator("#progress")).to_contain_text("0 of")
    page.keyboard.press("Escape")
    open_save(page)
    expect(page.locator("#save-dialog")).not_to_contain_text("Nothing new.")


@pytest.mark.parametrize(
    ("url", "dialog", "field"),
    [("**/sync/save?*", "save", SAVE_INPUT), ("**/api/backup", "settings", "[accept*=json]")],
)
def test_a_refused_upload_asks_to_sign_in(
    page: Page,  # noqa: F811
    site: str,  # noqa: F811
    url: str,
    dialog: str,
    field: str,
) -> None:
    page.route(url, lambda r: r.fulfill(status=401, json={"detail": "no"}))
    open_next(page, site)
    (open_save if dialog == "save" else open_settings)(page)
    page.locator(field).set_input_files(PAYLOAD)
    link = page.get_by_role("link", name="Sign in through Steam")
    expect(link).to_have_attribute("href", "/auth/steam/login")


def test_other_screens_can_open_the_save_panel(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    page.evaluate(
        """async () => {
            const { mount } = await import("/next/js/save.js");
            const state = { save: null, view: { checklists: [], markers: [] }, config: {} };
            const store = { get: () => state, subscribe() {} };
            const provided = {};
            const ctx = { store, provide: (name, fn) => { provided[name] = fn; } };
            mount(document.body.appendChild(document.createElement("div")), ctx);
            provided.openSave();
        }"""
    )
    expect(page.locator("dialog[open]")).to_have_count(1)


def test_room_for_point_editing(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_settings(page)
    slot = page.locator('[role="switch"] + #settings-edit')
    expect(slot).to_be_attached()
    expect(slot).to_be_hidden()


def test_a_failed_reload_is_not_a_failed_import(page: Page, site: str) -> None:  # noqa: F811
    open_next(page, site)
    open_save(page)
    page.route("**/progress", lambda route: route.fulfill(status=500, json={"detail": "boom"}))
    page.locator(SAVE_INPUT).set_input_files(PAYLOAD)
    dialog = page.locator("#save-dialog")
    expect(dialog).to_contain_text("The save was imported, but the page could not be refreshed")
    assert "Import failed" not in dialog.inner_text()


@pytest.fixture
def with_bag(frontier: Path) -> None:  # noqa: F811
    local = {"groups": [], "places": {}, "items": {}}
    (frontier / "frontier" / "main" / "inventory.local.json").write_text(json.dumps(local))


def test_save_panel_tells_the_two_dates_apart(with_bag: None, page: Page, site: str) -> None:  # noqa: F811
    assert page.request.post(f"{site}{MODE_API}/sync/save", data=SAVE).ok
    saved = {"imported": True, "saved_at": "2026-03-04T12:00:00Z", "groups": [], "places": {}}
    page.route("**/inventory", lambda route: route.fulfill(json=saved))
    open_next(page, site)
    open_save(page)
    dialog = page.locator("#save-dialog")
    expect(dialog).to_contain_text("Saved by the game: Mar 4, 2026")
    expect(dialog).to_contain_text("Read by Cairn: ")


def test_coming_back_to_the_tab_reloads_once_a_minute(page: Page, site: str) -> None:  # noqa: F811
    api = f"{site}{MODE_API}/progress"
    open_next(page, site)
    back = "document.dispatchEvent(new Event('visibilitychange'))"
    assert page.request.put(api, data={"item": "marker:bones/rib", "done": True}).ok
    page.evaluate(back)
    expect(page.locator("#progress")).to_contain_text("1 of")
    assert page.request.put(api, data={"item": "marker:bones/skull", "done": True}).ok
    page.evaluate(back)
    page.wait_for_timeout(300)
    expect(page.locator("#progress")).to_contain_text("1 of")
