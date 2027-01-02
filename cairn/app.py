"""HTTP API and static web UI."""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import math
import os
import re
import secrets
import threading
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.routing import get_route_path
from pydantic import BaseModel, Field

from .i18n import catalogue, languages
from .packs import (
    Checklist,
    Mode,
    PackStore,
    guides_from_json,
    local_areas_from_json,
    local_icons,
    locations_from_json,
    seed_packs,
    set_aside_legacy_packs,
)
from .progress import (
    BACKUP_FORMAT,
    NOTE_MAX,
    BackupError,
    DeliveredError,
    ProgressStore,
    check_backup,
    check_delivered,
    summarise,
    with_needs,
)
from .auth import (
    SESSION_DAYS, STATE_MINUTES, AuthError, AuthStore, Verifier, ask_steam, login_url, new_state, normalise_origin,
    profile_for,
)


def host_of(value: str) -> str:
    """Lower-case host[:port] without default ports, from 'host[:port]' or a URL."""
    netloc = urlsplit(value if "//" in value else "//" + value).netloc.lower()
    for default in (":443", ":80"):
        if netloc.endswith(default):
            netloc = netloc[: -len(default)]
    return netloc
from . import areas, camp, inventory, places, unlocks
from . import onedrive as od
from . import saves
from .steam import STEAM_ID_RE, Fetcher, SteamError, can_sync, fetch_summary, fetch_unlocked, sync_mode

log = logging.getLogger("cairn")

# Steam or Microsoft refused or failed. Not 502: proxies such as Cloudflare replace a 502's
# body with their own page, and the player would lose the reason.
UPSTREAM_FAILED = 424

ROOT = Path(__file__).resolve().parent.parent

PROFILE_RE = r"^[A-Za-z0-9_-]{1,64}$"
ProfileQ = Query("default", pattern=PROFILE_RE)
ACCESS_EMAIL = "cf-access-authenticated-user-email"  # set by Cloudflare Access


def parse_access_profiles(text: str) -> dict[str, str]:
    """CAIRN_ACCESS_PROFILES, "email=profile,...", as {lower-case email: profile}."""
    out = {}
    for pair in filter(None, (p.strip() for p in text.split(","))):
        email, _, profile = (s.strip() for s in pair.partition("="))
        if "@" not in email or not re.match(PROFILE_RE, profile):
            raise ValueError("CAIRN_ACCESS_PROFILES must be a comma-separated list of email=profile")
        out[email.lower()] = profile
    return out


@dataclass
class User:
    profile: str  # progress profile
    steam_id: str | None
    admin: bool  # may edit shared pack data


ASSET_PATH = re.compile(r"^/api/games/[^/]+/assets/")
ASSET_CACHE = "private, max-age=604800, stale-while-revalidate=86400"  # a week


@functools.lru_cache(maxsize=8)
def _locations(path: str, _mtime: int) -> dict[str, list[list[float]]]:
    """A checklist's locations file, read once per change (the mtime is part of the key)."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return {}
    return locations_from_json(data)


@functools.lru_cache(maxsize=8)
def _local_areas(
    path: str,
    _mtime: int,
) -> tuple[
    str | None,
    list[dict[str, Any]],
    dict[str, tuple[str | None, list[list[float]], dict[str, list[list[float]]]]],
    dict[str, str],
]:
    """A checklist's local habitat areas file, read once per change; bad parts are skipped."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return None, [], {}, {}
    return local_areas_from_json(data, path)


@functools.lru_cache(maxsize=8)
def _guide_json(path: str, _mtime: int) -> Any:
    """A checklist's local item guide file, read once per change; broken files give None."""
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError) as e:
        log.warning("%s: %s; ignored", path, e)
        return None


def _mtime(path: Path) -> int | None:
    """The file's mtime in ns, or None when it is missing."""
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


def _interface_text(web_dir: Path, lang: str) -> dict[str, str]:
    """The page's interface text for a language (web/i18n/<lang>.json); {} when missing or broken."""
    try:
        raw = json.loads((web_dir / "i18n" / f"{lang}.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, RecursionError):
        return {}
    if not isinstance(raw, dict):
        return {}
    return {k: v for k, v in raw.items() if isinstance(k, str) and isinstance(v, str) and v.strip()}


class DoneIn(BaseModel):
    item: str
    done: bool


class NoteIn(BaseModel):
    item: str = Field(max_length=200)
    text: str = Field(max_length=NOTE_MAX)  # empty deletes the note


class SettingsIn(BaseModel):
    reveal: str | None = None
    delivered: dict[str, dict[str, int]] | None = None  # the whole map: refused
    deliver: dict[str, dict[str, int]] | None = None  # only these counts; zero removes one


class OneDriveLinkIn(BaseModel):
    folder: str | None = Field(None, max_length=500)  # empty: stop fetching this mode's save
    file: str | None = Field(None, max_length=200)
    tz: int | None = None  # the browser's getTimezoneOffset(), for the save's local timestamp


class ProfileIn(BaseModel):
    steam_id: str | None = None  # SteamID64; null unlinks


class MarkerIn(BaseModel):
    category: str
    map: str | None = None
    name: str = Field(min_length=1, max_length=200)
    lat: float
    lng: float
    notes: str = Field("", max_length=4000)
    links: list[str] = Field(default_factory=list, max_length=20)
    variant: str | None = None


class MarkerPatch(BaseModel):
    map: str | None = None
    name: str | None = Field(None, min_length=1, max_length=200)
    lat: float | None = None
    lng: float | None = None
    notes: str | None = Field(None, max_length=4000)
    links: list[str] | None = Field(None, max_length=20)
    variant: str | None = None


def create_app(
    packs_dir: Path | None = None,
    db_path: Path | str | None = None,
    editing: bool | None = None,
    steam_key: str | None = None,
    steam_fetch: Fetcher = fetch_unlocked,
    sync_hours: float | None = None,
    auth: str | None = None,
    public_url: str | None = None,
    admins: list[str] | set[str] | None = None,
    users: list[str] | set[str] | None = None,
    openid_ask: Verifier = ask_steam,
    summary_fetch=fetch_summary,
    onedrive_client: str | None = None,
    onedrive_tenant: str | None = None,
    onedrive_http: od.Http | None = None,
    onedrive_minutes: float | None = None,
    access_profiles: str | None = None,
) -> FastAPI:
    # Defaults assume a source checkout; the Docker image sets these.
    web_dir = Path(os.environ.get("CAIRN_WEB_DIR", ROOT / "web"))
    packs_dir = Path(packs_dir or os.environ.get("CAIRN_PACKS_DIR", ROOT / "packs"))
    db_path = db_path or os.environ.get("CAIRN_DB", ROOT / "data" / "cairn.db")
    if editing is None:
        editing = os.environ.get("CAIRN_EDITING", "0").lower() in ("1", "true", "yes")

    # Upgrade path from pre-format-1 packs: set them aside, seed the new
    # layout, then merge back any markers the new packs do not have.
    legacy = set_aside_legacy_packs(packs_dir)
    seed_dir = os.environ.get("CAIRN_SEED_PACKS_DIR")
    if seed_dir:
        seed_packs(packs_dir, Path(seed_dir))
    store = PackStore(packs_dir)
    if legacy:
        store.merge_legacy_markers(legacy)

    def resolve_legacy(old_id: str) -> tuple[str, str] | None:
        mode = store.resolve_previous_id(old_id)
        return (mode.game.id, mode.id) if mode else None

    progress = ProgressStore(db_path, resolve_legacy)

    def move_renamed_items() -> None:
        # Progress saved under a checklist's old id (checklist previous_ids) moves to its items.
        for mode, moves in store.moved_items():
            if n := progress.move_items(mode, moves):
                log.warning("Moved %d saved rows in %s/%s to renamed checklists", n, mode.game.id, mode.id)

    move_renamed_items()

    steam_key = steam_key if steam_key is not None else os.environ.get("STEAM_API_KEY", "").strip()
    if sync_hours is None:
        sync_hours = float(os.environ.get("CAIRN_SYNC_HOURS", "6") or 0)

    def sync_everything() -> None:
        """Background sync: every profile with a linked Steam ID, every mode that can sync.
        With sign-in on, only players with a current session (signed in within the
        last SESSION_DAYS), so people who tried Cairn once stop using API quota."""
        active = accounts.active_steam_ids() if accounts else None
        for profile, steam_id in progress.profiles_with("steam_id").items():
            if active is not None and steam_id not in active:
                continue
            for game in store.games.values():
                for mode in game.modes.values():
                    if not can_sync(mode):
                        continue
                    try:
                        result = sync_mode(progress, profile, mode, steam_id, steam_key, steam_fetch)
                        if result.added:
                            log.warning("Steam sync %s %s/%s: +%d", profile, game.id, mode.id, len(result.added))
                    except SteamError as exc:
                        log.warning("Steam sync %s %s/%s failed: %s", profile, game.id, mode.id, exc)

    # ---- OneDrive save sync (ADR 0005) ----
    onedrive_client = (onedrive_client if onedrive_client is not None
                       else os.environ.get("CAIRN_ONEDRIVE_CLIENT_ID", "")).strip()
    onedrive_tenant = (onedrive_tenant or os.environ.get("CAIRN_ONEDRIVE_TENANT", "") or "common").strip()
    if onedrive_minutes is None:
        onedrive_minutes = float(os.environ.get("CAIRN_ONEDRIVE_MINUTES", "10") or 0)
    drive = od.OneDrive(db_path, onedrive_client, onedrive_tenant, onedrive_http) if onedrive_client else None

    def find_mode(game_id: str, mode_id: str) -> Mode | None:
        game = store.games.get(game_id)
        return game.modes.get(mode_id) if game else None

    def onedrive_import(link: od.Link, mode: Mode, force: bool = False) -> dict | None:
        """Fetch a linked save and import it if it changed. None when it hadn't. Records the
        check, and raises OneDriveError or SaveError with a message for the player."""
        try:
            fetched = drive.fetch(link, saves.max_bytes(mode.save_format()), force)
            if fetched is None:
                drive.record(link)
                return None
            result = saves.import_save(progress, link.profile, mode, fetched.data, fetched.name, link.tz_offset)
        except (od.OneDriveError, saves.SaveError) as exc:
            drive.record(link, error=str(exc))
            raise
        drive.record(link, etag=fetched.etag)
        return {**result, "file": fetched.name}

    def sync_onedrive() -> None:
        """Background check of every linked save. With sign-in on, only players with a current
        session, as for Steam."""
        active = {profile_for(s) for s in accounts.active_steam_ids()} if accounts else None
        for link in drive.links():
            mode = find_mode(link.game, link.mode)
            if mode is None or not mode.save_items() or not saves.available(mode.save_format()):
                continue
            if active is not None and link.profile not in active:
                continue
            try:
                result = onedrive_import(link, mode)
                if result and result["added"]:
                    log.warning("OneDrive sync %s %s/%s: +%d", link.profile, link.game, link.mode, len(result["added"]))
            except (od.OneDriveError, saves.SaveError) as exc:
                log.warning("OneDrive sync %s %s/%s failed: %s", link.profile, link.game, link.mode, exc)
            except Exception:  # one player's bad file mustn't stop the others' syncs
                log.exception("OneDrive sync %s %s/%s failed", link.profile, link.game, link.mode)

    stop = threading.Event()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if steam_key and sync_hours > 0:
            def loop() -> None:
                # First sync a minute after start, then every sync_hours.
                wait = 60.0
                while not stop.wait(wait):
                    sync_everything()
                    wait = sync_hours * 3600
            threading.Thread(target=loop, name="steam-sync", daemon=True).start()
        if drive and onedrive_minutes > 0:
            def drive_loop() -> None:
                wait = 90.0
                while not stop.wait(wait):
                    try:
                        sync_onedrive()
                    except Exception:
                        log.exception("OneDrive sync failed")
                    wait = onedrive_minutes * 60
            threading.Thread(target=drive_loop, name="onedrive-sync", daemon=True).start()
        yield
        stop.set()

    app = FastAPI(title="Cairn", lifespan=lifespan)
    app.state.sync_everything = sync_everything
    app.state.sync_onedrive = sync_onedrive

    # ---- sign-in ----
    # "none": no accounts; progress belongs to the ?profile= query parameter
    # (single user on a trusted network). "steam": everyone signs in through
    # Steam and only sees their own progress; only admins edit pack data.
    auth = (auth or os.environ.get("CAIRN_AUTH", "none")).strip().lower()
    if auth not in ("none", "steam"):
        raise ValueError(f"CAIRN_AUTH must be 'none' or 'steam', not {auth!r}")
    # With "none" behind Cloudflare Access, these people get their own progress and can't edit markers.
    by_email = parse_access_profiles(
        os.environ.get("CAIRN_ACCESS_PROFILES", "") if access_profiles is None else access_profiles)
    if by_email and auth != "none":
        raise ValueError("CAIRN_ACCESS_PROFILES only works with CAIRN_AUTH=none")

    def access_profile(request: Request) -> str | None:
        return by_email.get(request.headers.get(ACCESS_EMAIL, "").strip().lower())

    public_url = (public_url or os.environ.get("CAIRN_PUBLIC_URL", "")).strip().rstrip("/")
    if auth == "steam" and not re.match(r"^https?://[^/]+(/.*)?$", public_url):
        raise ValueError("CAIRN_AUTH=steam needs CAIRN_PUBLIC_URL, the address people open Cairn at (https://...)")

    def id_list(value, env: str) -> list[str]:
        if value is None:
            value = os.environ.get(env, "").split(",")
        return [v.strip() for v in value if v and v.strip()]

    admin_list = id_list(admins, "CAIRN_ADMINS")
    admins = set(admin_list)
    owner = admin_list[0] if admin_list else None  # takes over pre-sign-in progress
    user_list = id_list(users, "CAIRN_USERS")
    anyone = "*" in user_list  # "*": any Steam account may sign in
    allowed = admins | set(user_list)
    public_origin = normalise_origin(public_url) if public_url else ""
    secure_cookie = public_url.startswith("https://")
    # __Host- cookies can't be set by sibling subdomains and must be Secure, path=/.
    SESSION_COOKIE = "__Host-cairn_session" if secure_cookie else "cairn_session"
    STATE_COOKIE = "__Host-cairn_state" if secure_cookie else "cairn_state"
    accounts = AuthStore(db_path) if auth == "steam" else None
    if auth == "steam":
        if not secure_cookie:
            log.warning("CAIRN_PUBLIC_URL is not https: sign-in cookies will be sent unencrypted")
        if not anyone and not user_list:
            log.warning("CAIRN_USERS is empty: only CAIRN_ADMINS can sign in")
    OPEN_PATHS = {"/api/health", "/api/config"}

    @app.middleware("http")
    async def cache_headers(request: Request, call_next):
        # Make browsers and CDNs (e.g. Cloudflare caches .js by default) revalidate
        # the UI on every load, and never store API or sign-in responses: a stale
        # module after an upgrade breaks the page.
        response = await call_next(request)
        path = get_route_path(request.scope)
        if ASSET_PATH.match(path) and response.status_code == 200:
            # Map tiles and images: a map view loads hundreds, and they don't change
            # once installed. Private, as they can sit behind sign-in.
            response.headers["Cache-Control"] = ASSET_CACHE
        elif path.startswith(("/api/", "/auth/")):
            response.headers["Cache-Control"] = "no-store"
        elif "cache-control" not in response.headers:
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.middleware("http")
    async def guard(request: Request, call_next):
        request.state.user = None
        if auth == "steam":
            if request.method not in ("GET", "HEAD", "OPTIONS"):
                origin = request.headers.get("origin")
                site = request.headers.get("sec-fetch-site")
                if (origin and origin.lower() != public_origin) or site in ("cross-site", "same-site"):
                    return JSONResponse({"detail": "cross-site request refused"}, status_code=403)
            # Match the path the router will see (without any root_path prefix).
            path = get_route_path(request.scope)
            if path.startswith("/api/") and path not in OPEN_PATHS:
                steam_id = accounts.session_steam_id(request.cookies.get(SESSION_COOKIE))
                if steam_id is None or not (anyone or steam_id in allowed):
                    return JSONResponse({"detail": "sign in first"}, status_code=401)
                request.state.user = User(profile_for(steam_id), steam_id, steam_id in admins)
        return await call_next(request)

    def current_user(request: Request, profile: str = ProfileQ) -> User:
        if auth == "steam":
            # Fail closed: only a request the guard authenticated gets a user.
            if request.state.user is None:
                raise HTTPException(401, "sign in first")
            return request.state.user
        if own := access_profile(request):
            return User(own, progress.get_profile_setting(own, "steam_id"), False)
        return User(profile, progress.get_profile_setting(profile, "steam_id"), True)

    def signin_error(code: str) -> RedirectResponse:
        resp = RedirectResponse(f"/?signin_error={quote(code)}", status_code=303)
        resp.delete_cookie(STATE_COOKIE, path="/", secure=secure_cookie, httponly=True)
        return resp

    @app.get("/auth/steam/login")
    def steam_login(request: Request) -> RedirectResponse:
        if auth != "steam":
            raise HTTPException(404, "sign-in is not enabled")
        # The state cookie must be set on the host Steam will return to. If this
        # was opened on another one (LAN IP, different name), go there first.
        # Only the host is compared (TLS usually ends at the proxy, so the scheme
        # seen here is http), and only one hop is made, so a proxy that rewrites
        # Host can't cause a loop.
        seen = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
        if host_of(seen) != host_of(public_url) and request.query_params.get("hop") != "1":
            return RedirectResponse(public_url + "/auth/steam/login?hop=1", status_code=302)
        state = new_state()
        resp = RedirectResponse(login_url(public_url, state), status_code=302)
        resp.set_cookie(STATE_COOKIE, state, max_age=STATE_MINUTES * 60, httponly=True, secure=secure_cookie,
                        samesite="lax", path="/")
        return resp

    @app.get("/auth/steam/callback")
    def steam_callback(request: Request) -> RedirectResponse:
        if auth != "steam":
            raise HTTPException(404, "sign-in is not enabled")
        try:
            steam_id = accounts.verify(dict(request.query_params), public_url, request.cookies.get(STATE_COOKIE),
                                       openid_ask)
        except AuthError as exc:
            log.warning("Steam sign-in refused: %s (%s)", exc.code, exc)
            return signin_error(exc.code)
        if not (anyone or steam_id in allowed):
            log.warning("Steam sign-in refused: %s is not in CAIRN_USERS", steam_id)
            return signin_error("not_allowed")
        profile = profile_for(steam_id)
        # The owner's first sign-in takes over progress saved before sign-in existed.
        if steam_id == owner and progress.claim_profile("default", profile):
            log.warning("Moved the 'default' profile's progress to %s", profile)
        progress.set_profile_setting(profile, "steam_id", steam_id)
        if steam_key:
            for k, v in summary_fetch(steam_id, steam_key).items():
                progress.set_profile_setting(profile, k, v or None)
        resp = RedirectResponse("/", status_code=303)
        resp.delete_cookie(STATE_COOKIE, path="/", secure=secure_cookie, httponly=True)
        resp.set_cookie(
            SESSION_COOKIE, accounts.create_session(steam_id), max_age=SESSION_DAYS * 86400,
            httponly=True, secure=secure_cookie, samesite="lax", path="/",
        )
        return resp

    # ---- OneDrive sign-in (ADR 0005): Microsoft's authorization code flow with PKCE ----

    ONEDRIVE_COOKIE = "__Host-cairn_onedrive" if secure_cookie else "cairn_onedrive"
    MODE_REF = re.compile(r"^[a-z0-9][a-z0-9-]*/[a-z0-9][a-z0-9-]*$")

    def browser_profile(request: Request) -> str | None:
        """Whose OneDrive a sign-in is for. /auth/ routes are outside the /api/ guard, so check here."""
        if auth != "steam":
            return access_profile(request) or request.query_params.get("profile") or "default"
        steam_id = accounts.session_steam_id(request.cookies.get(SESSION_COOKIE))
        return profile_for(steam_id) if steam_id and (anyone or steam_id in allowed) else None

    def onedrive_done(result: str, back: str = "") -> RedirectResponse:
        # Only fixed result codes go in the URL; Microsoft's own text goes to the log.
        resp = RedirectResponse(f"/?onedrive={quote(result)}" + (f"#{back}" if MODE_REF.match(back) else ""),
                                status_code=303)
        resp.delete_cookie(ONEDRIVE_COOKIE, path="/", secure=secure_cookie, httponly=True)
        return resp

    @app.get("/auth/onedrive/login")
    def onedrive_login(request: Request) -> RedirectResponse:
        d = need_drive()
        back = request.query_params.get("back", "")
        if public_url:
            # The state cookie must be on the host Microsoft returns to (see steam_login).
            seen = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
            if host_of(seen) != host_of(public_url) and request.query_params.get("hop") != "1":
                return RedirectResponse(f"{public_url}/auth/onedrive/login?hop=1&back={quote(back)}", status_code=302)
        profile = browser_profile(request)
        if profile is None:
            return RedirectResponse("/", status_code=303)
        base = public_url or str(request.base_url).rstrip("/")
        url, state = d.start_login(profile, base + "/auth/onedrive/callback", back if MODE_REF.match(back) else "")
        resp = RedirectResponse(url, status_code=302)
        resp.set_cookie(ONEDRIVE_COOKIE, state, max_age=od.LOGIN_MINUTES * 60, httponly=True, secure=secure_cookie,
                        samesite="lax", path="/")
        return resp

    @app.get("/auth/onedrive/callback")
    def onedrive_callback(request: Request) -> RedirectResponse:
        d = need_drive()
        q = request.query_params
        state = q.get("state", "")
        if not state or not secrets.compare_digest(state, request.cookies.get(ONEDRIVE_COOKIE, "")):
            log.warning("OneDrive sign-in refused: its state doesn't match this browser's")
            return onedrive_done("expired")
        flow = d.take_login(state)
        if flow is None:
            return onedrive_done("expired")
        back = flow["back"]
        if auth == "steam" and browser_profile(request) != flow["profile"]:
            log.warning("OneDrive sign-in refused: finished by a different Cairn account than started it")
            return onedrive_done("failed", back)
        if q.get("error"):
            reason = q.get("error_description", "")[:500]
            log.warning("OneDrive sign-in for %s refused by Microsoft: %s %s", flow["profile"], q.get("error")[:100], reason)
            code = ("tenant" if "AADSTS50059" in reason or "AADSTS50194" in reason
                    else "blocked" if "AADSTS53" in reason
                    else "declined" if q.get("error") in ("access_denied", "consent_required") else "failed")
            return onedrive_done(code, back)
        try:
            d.finish_login(flow, q.get("code", ""))
        except od.OneDriveError as exc:
            log.warning("OneDrive sign-in for %s failed: %s", flow["profile"], exc)
            return onedrive_done("failed", back)
        return onedrive_done("connected", back)

    @app.post("/auth/logout")
    def logout(request: Request) -> JSONResponse:
        if accounts:
            accounts.end_session(request.cookies.get(SESSION_COOKIE))
        resp = JSONResponse({"signed_in": False})
        resp.delete_cookie(SESSION_COOKIE, path="/", secure=secure_cookie, httponly=True)
        return resp

    @app.get("/auth/me")
    def me(request: Request) -> dict:
        if auth != "steam":
            return {"auth": "none", "signed_in": False}
        steam_id = accounts.session_steam_id(request.cookies.get(SESSION_COOKIE))
        if steam_id is None or not (anyone or steam_id in allowed):
            return {"auth": "steam", "signed_in": False}
        profile = profile_for(steam_id)
        return {
            "auth": "steam", "signed_in": True, "steam_id": steam_id, "admin": steam_id in admins,
            "name": progress.get_profile_setting(profile, "name") or steam_id,
            "avatar": progress.get_profile_setting(profile, "avatar"),
        }

    def get_mode(game_id: str, mode_id: str) -> Mode:
        mode = store.get_mode(game_id, mode_id)
        if mode is None:
            raise HTTPException(404, f"no mode {game_id}/{mode_id}")
        return mode

    def guide_doc(mode: Mode, checklist: Checklist) -> dict[str, Any] | None:
        """The checklist's local item guide, re-read when the file changes; None without a file."""
        if checklist.guide_file is None:
            return None
        mtime = _mtime(checklist.guide_file)
        if mtime is None:
            return None
        return guides_from_json(
            _guide_json(str(checklist.guide_file), mtime), mode, checklist, str(checklist.guide_file)
        )

    def require_editing(user: User) -> None:
        if not editing:
            raise HTTPException(403, "editing is disabled; set CAIRN_EDITING=1")
        if not user.admin:
            raise HTTPException(403, "only admins can edit markers")

    @app.get("/api/health")
    def health() -> dict:
        return {
            "status": "ok",
            "games": len(store.games),
            "modes": sum(len(g.modes) for g in store.games.values()),
        }

    @app.get("/api/config")
    def config(request: Request) -> dict:
        return {"editing": editing and access_profile(request) is None, "steam": bool(steam_key), "auth": auth,
                # Who Cloudflare Access says this is, for the page to show with a sign-out link.
                "email": request.headers.get(ACCESS_EMAIL) if auth == "none" else None,
                "saves": sorted(f for f in saves.READERS if saves.available(f)),
                "onedrive": drive is not None}

    @app.get("/api/profile")
    def get_profile(user: User = Depends(current_user)) -> dict:
        return {"steam_id": progress.get_profile_setting(user.profile, "steam_id")}

    @app.put("/api/profile")
    def set_profile(body: ProfileIn, user: User = Depends(current_user)) -> dict:
        if auth == "steam":
            raise HTTPException(400, "your Steam account is set by signing in")
        profile = user.profile
        steam_id = (body.steam_id or "").strip() or None
        if steam_id is not None and not STEAM_ID_RE.match(steam_id):
            raise HTTPException(400, "steam_id must be a 17-digit SteamID64 (starts 7656119)")
        progress.set_profile_setting(profile, "steam_id", steam_id)
        return {"steam_id": steam_id}

    @app.get("/api/backup")
    def download_backup(user: User = Depends(current_user)) -> Response:
        """All of the signed-in profile's progress, every game and mode, as a JSON file."""
        from datetime import datetime, timezone

        now = datetime.now(timezone.utc)
        body = {"cairn_backup": BACKUP_FORMAT, "exported_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                **progress.export_profile(user.profile)}
        return Response(json.dumps(body, indent=1), media_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="cairn-backup-{now:%Y-%m-%d}.json"'})

    @app.post("/api/backup")
    async def restore_backup(request: Request, user: User = Depends(current_user)) -> dict:
        """Adds a backup file's progress to the signed-in profile; removes nothing."""
        limit = 50 * 1024 * 1024
        length = request.headers.get("content-length")
        if length is not None and (not length.isdigit() or int(length) > limit):
            raise HTTPException(413, "that file is too big to be a Cairn backup")
        data = await request.body()
        if len(data) > limit:
            raise HTTPException(413, "that file is too big to be a Cairn backup")
        try:
            backup = check_backup(json.loads(data))
        except (ValueError, UnicodeDecodeError) as exc:  # BackupError and JSONDecodeError are ValueErrors
            raise HTTPException(400, str(exc) if isinstance(exc, BackupError) else "that file isn't a Cairn backup")
        try:
            added = progress.restore_profile(user.profile, backup)
        except BackupError as exc:
            raise HTTPException(400, str(exc))
        move_renamed_items()  # a backup from before a checklist was split
        return {"added": added, "in_file": len(backup["done"])}

    @app.get("/api/games")
    def list_games() -> list[dict]:
        return [g.summary() for g in store.games.values()]

    @app.get("/api/overview")
    def overview(user: User = Depends(current_user)) -> dict:
        """Each mode's overall progress for this profile, for the game picker: {"game/mode": {...}}."""
        out = {}
        for game in store.games.values():
            for mode in game.modes.values():
                s = summarise(mode, progress.done(user.profile, mode))
                out[f"{game.id}/{mode.id}"] = {"done": s["done"], "total": s["total"], "percent": s["percent"]}
        return out

    @app.get("/api/games/{game_id}/assets/{path:path}")
    def asset(game_id: str, path: str) -> FileResponse:
        game = store.games.get(game_id)
        if game is None:
            raise HTTPException(404, "no such game")
        base = (game.path / "assets").resolve()
        target = (base / path).resolve()
        if not target.is_relative_to(base) or not target.is_file():
            raise HTTPException(404, "no such asset")
        return FileResponse(target)

    base = "/api/games/{game_id}/modes/{mode_id}"

    @app.get(base)
    def mode_detail(game_id: str, mode_id: str) -> dict:
        mode = get_mode(game_id, mode_id)
        # Inventory item images reach the page with the inventory, not with every pack.
        used = {"category", *mode.checklists}
        icons = {k: v for k, v in local_icons(mode).items() if k.partition("/")[0] in used}
        return {**mode.to_api(), "languages": languages(mode.path), "icons": icons,
                "inventory": inventory.load(mode) is not None}

    @app.get(base + "/i18n/{lang}")
    def mode_i18n(game_id: str, mode_id: str, lang: str) -> dict:
        mode = get_mode(game_id, mode_id)
        if lang not in languages(mode.path):
            raise HTTPException(404, f"no {lang!r} translation for {game_id}/{mode_id}")
        return catalogue(mode.path, lang)

    @app.get(base + "/inventory")
    def get_inventory(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        """The inventory of the profile's last imported save; 404 without inventory.local.json."""
        mode = get_mode(game_id, mode_id)
        local = inventory.load(mode)
        if local is None:
            raise HTTPException(404, "this mode has no inventory")
        stored = progress.get_setting(user.profile, mode, inventory.SETTING)
        return inventory.view(local, stored, local_icons(mode))

    @app.get(base + "/places")
    def get_places(game_id: str, mode_id: str) -> dict:
        """Where entries are on the map and who gives each mission, from places.local.json. The
        page shows it only on the sheet of an entry that is open at the player's reveal level."""
        return places.load(get_mode(game_id, mode_id))

    @app.get(base + "/unlocks")
    def get_unlocks(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        """What each mission unlocks, from unlocks.local.json, and the ability level and camp
        upgrades in the profile's last imported save. The page shows only what is open at the
        reveal level."""
        mode = get_mode(game_id, mode_id)
        stored = progress.get_setting(user.profile, mode, unlocks.SETTING)
        done = progress.done(user.profile, mode)
        out = unlocks.view(unlocks.load(mode), stored, done, progress.sources(user.profile, mode))
        if ledger := camp.load(mode):
            out["missions"].setdefault(ledger["mission"], {})["camp"] = ledger["name"]
            if upgrades := camp.view(ledger, progress.get_setting(user.profile, mode, camp.SETTING), done):
                out["camp"] = upgrades
        return out

    @app.get(base + "/progress")
    def get_progress(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        mode = get_mode(game_id, mode_id)
        profile = user.profile
        done = progress.done(profile, mode)
        return {
            "done": sorted(with_needs(mode, done) & mode.tracked_keys()),
            "summary": summarise(mode, done),
            "reveal": progress.reveal(profile, mode),
            "delivered": known_delivered(mode, progress.delivered(profile, mode)),
            "sources": progress.sources(profile, mode),
            "notes": progress.notes(profile, mode),
            "steam": {
                "available": can_sync(mode),
                "last_sync": json.loads(progress.get_setting(profile, mode, "steam_last_sync") or "null"),
            },
            "save": {
                # The pack can link entries to a save file; set_up says the server has what it needs.
                "available": bool(mode.save_items()),
                "set_up": saves.available(mode.save_format()),
                # Why import can't run yet, for the UI: None when it can.
                "problem": saves.problem(mode.save_format()),
                "last_import": json.loads(progress.get_setting(profile, mode, "save_last_import") or "null"),
                "onedrive": link.to_api() if drive and (link := drive.link(profile, game_id, mode_id)) else None,
            },
        }

    @app.get(base + "/history")
    def get_history(game_id: str, mode_id: str, limit: int = 500, user: User = Depends(current_user)) -> dict:
        """When each done item was marked and by what ("user", "steam", "save"), newest first."""
        mode = get_mode(game_id, mode_id)
        tracked = mode.tracked_keys()
        rows = [r for r in progress.history(user.profile, mode) if r[0] in tracked]
        limit = max(1, min(limit, 5000))
        return {
            "total": len(rows),
            "entries": [{"item": item, "at": at, "source": source} for item, at, source in rows[:limit]],
        }

    @app.get(base + "/locations/{checklist_id}/{item_id}")
    def locations(game_id: str, mode_id: str, checklist_id: str, item_id: str,
                  user: User = Depends(current_user)) -> dict:
        """Where a checklist entry can be found, with any local-only habitat areas and groups.

        Points come from checklists/<id>.locations.json on the mode's default map;
        areas, label, source and groups come from checklists/<id>.locations.local.json.
        """
        mode = get_mode(game_id, mode_id)
        checklist = mode.checklists.get(checklist_id)
        if checklist is None or item_id not in checklist.located:
            raise HTTPException(404, "no locations for that entry")
        points: list[list[float]] = []
        if (
            checklist.locations_file is not None
            and (mtime := _mtime(checklist.locations_file)) is not None
        ):
            points = _locations(str(checklist.locations_file), mtime).get(item_id, [])
        areas: list[list[float]] = []
        areas_label: str | None = None
        areas_source: str | None = None
        groups: list[dict[str, Any]] = []
        note: str | None = None
        if checklist.areas_file is not None and (mtime := _mtime(checklist.areas_file)) is not None:
            source, group_defs, entries, notes = _local_areas(str(checklist.areas_file), mtime)
            note = notes.get(item_id)
            entry = entries.get(item_id)
            if entry is not None:
                label, item_points, item_group_points = entry
                if item_points:
                    areas_label, areas = label, item_points
                    areas_source = source
                groups = [
                    {**group, "points": item_group_points[group["id"]]}
                    for group in group_defs
                    if item_group_points.get(group["id"])
                ]
        return {
            "map": mode.default_map,
            "points": points,
            "areas": areas,
            "areas_label": areas_label,
            "areas_source": areas_source,
            "groups": groups,
            "note": note,
        }

    def guide_group(checklist: Any, doc: dict, group: dict) -> dict:
        names = {i.id: i.name for i in checklist.items()}
        return {
            "id": group["id"],
            "title": group["title"],
            "note": group["note"],
            "deposit": group.get("deposit"),
            "items": [
                {
                    "id": member,
                    "key": f"check:{checklist.id}/{member}",
                    "name": names.get(member, member),
                    "entry": doc["items"].get(member),
                }
                for member in group["items"]
            ],
        }

    def entry_points(mode: Any, off: set[str], habitat: bool = False):
        """Every located entry with the points the map would draw for it, and the group defs."""
        entries: list[tuple[str, list]] = []
        defs: dict[str, dict] = {}
        for checklist in mode.checklists.values():
            if not checklist.located:
                continue
            public: dict = {}
            if checklist.locations_file and (mtime := _mtime(checklist.locations_file)) is not None:
                public = _locations(str(checklist.locations_file), mtime)
            local: dict = {}
            if checklist.areas_file and (mtime := _mtime(checklist.areas_file)) is not None:
                _, group_defs, local, _ = _local_areas(str(checklist.areas_file), mtime)
                for group in group_defs:
                    defs.setdefault(group["id"], group)
            for item_id in checklist.located:
                groups = local[item_id][2] if item_id in local else {}
                if any(groups.values()):
                    points = [p for gid, pts in groups.items() if gid in defs and gid not in off for p in pts]
                else:
                    points = public.get(item_id, [])
                if habitat and item_id in local:
                    points = [*points, *local[item_id][1]]
                entries.append((f"{checklist.id}/{item_id}", points))
        return entries, list(defs.values())

    @app.get(base + "/areas")
    def map_areas(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        """The species types, regions and circle limits of areas.local.json, the mode groups of
        the local locations and the guide groups whose deliveries the save can show."""
        mode = get_mode(game_id, mode_id)
        deposits = []
        for checklist in mode.checklists.values():
            if checklist.guide_file is None or not (doc := guide_doc(mode, checklist)):
                continue
            deposits += [guide_group(checklist, doc, g) for g in doc["groups"] if g.get("deposit")]
        return {**areas.load(mode), "groups": entry_points(mode, set())[1], "deposit_groups": deposits}

    @app.get(base + "/lives-here")
    def lives_here(game_id: str, mode_id: str, region: str | None = None, lat: float | None = None,
                   lng: float | None = None, radius: float | None = None, off: str = "", hide: str = "",
                   south: float | None = None, west: float | None = None,
                   north: float | None = None, east: float | None = None, habitat: bool = False,
                   user: User = Depends(current_user)) -> dict:
        """How many spawn points each entry has in a region, a circle or a box (the whole map
        without any). `off` lists switched-off mode groups, `hide` the spoiler levels still
        closed. `habitat` counts the habitat areas too, as the map draws them."""
        mode = get_mode(game_id, mode_id)
        closed = {level for level in hide.split(",") if level}
        inside = None
        if region is not None:
            found = next((r for r in areas.load(mode)["regions"] if r["id"] == region), None)
            if found is None or found["spoiler"] in closed:
                raise HTTPException(404, "no such area")
            inside = areas.in_region(found)
        elif (lat, lng, radius) != (None, None, None):
            if any(v is None or not math.isfinite(v) for v in (lat, lng, radius)):
                raise HTTPException(422, "a circle needs lat, lng and radius")
            inside = areas.in_circle(lat, lng, radius)
        elif (box := (south, west, north, east)) != (None, None, None, None):
            if any(v is None or not math.isfinite(v) for v in box) or south > north or west > east:
                raise HTTPException(422, "a box needs south, west, north and east")
            inside = areas.in_box(*box)
        hidden = [a["polygon"] for a in mode.spoiler_areas
                  if a["map"] == mode.default_map and a["spoiler"] in closed]
        entries = entry_points(mode, {g for g in off.split(",") if g}, habitat)[0]
        return {"counts": areas.count(entries, inside, hidden)}

    @app.get(base + "/guides")
    def all_guides(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        """Every item guide of the mode at once; groups only reference their members."""
        mode = get_mode(game_id, mode_id)
        items: dict[str, dict] = {}
        groups: list[dict] = []
        levels = unlocks.load(mode)["guide_levels"] if mode.spoilers else None
        for checklist in mode.checklists.values():
            doc = guide_doc(mode, checklist)
            if not doc:
                continue
            # only what the per-item route would serve
            found = {
                f"{checklist.id}/{i}": doc["items"][i]
                for i in checklist.guided if i in doc["items"]
            }
            if not found:
                continue
            if levels is not None:
                last = mode.spoiler_ids()[-1]
                found = {ref: unlocks.gate(entry, levels.get(ref), last) for ref, entry in found.items()}
            items.update(found)
            groups += [
                {
                    "id": group["id"],
                    "checklist": checklist.id,
                    "title": group["title"],
                    "note": group["note"],
                    "deposit": group.get("deposit"),
                    "items": [f"{checklist.id}/{member}" for member in group["items"]],
                }
                for group in doc["groups"]
            ]
        return {"items": items, "groups": groups}

    @app.get(base + "/guides/{checklist_id}/{item_id}")
    def guide(game_id: str, mode_id: str, checklist_id: str, item_id: str,
              user: User = Depends(current_user)) -> dict:
        """An item's local guide: ingredients, notes and its group with every member's guide.

        Read from checklists/<id>.guide.local.json. 404 when the item has no guide.
        """
        mode = get_mode(game_id, mode_id)
        checklist = mode.checklists.get(checklist_id)
        if checklist is None or checklist.guide_file is None or item_id not in checklist.guided:
            raise HTTPException(404, "no guide for that entry")
        doc = guide_doc(mode, checklist)
        entry = doc["items"].get(item_id) if doc else None
        if entry is None:
            raise HTTPException(404, "no guide for that entry")
        group = next((g for g in doc["groups"] if item_id in g["items"]), None)
        out_group = guide_group(checklist, doc, group) if group is not None else None
        return {
            "source": doc["source"],
            "item": item_id,
            "key": f"check:{checklist.id}/{item_id}",
            "entry": entry,
            "group": out_group,
        }

    @app.get(base + "/export.csv")
    def export_csv(game_id: str, mode_id: str, lang: str = "",
                   user: User = Depends(current_user)) -> Response:
        """Every tracked entry in the mode, done or not, as a spreadsheet. Entries past
        the reveal level that aren't done yet are named "Hidden entry". With lang, a
        language the mode offers, pack text and the header row show in that language,
        falling back to English; any other value gives the plain English file."""
        import csv
        import io

        mode = get_mode(game_id, mode_id)
        profile = user.profile
        when = {item: (at, source) for item, at, source in progress.history(profile, mode)}
        met = with_needs(mode, set(when)) - set(when)  # done by their needs, so no date or source
        notes = progress.notes(profile, mode)
        levels = mode.spoiler_ids()
        reveal = progress.reveal(profile, mode)
        shown = levels[: levels.index(reveal) + 1] if reveal in levels else levels
        offered = bool(lang) and lang in languages(mode.path)
        pack = catalogue(mode.path, lang) if offered else {}
        interface = _interface_text(web_dir, lang) if offered else {}

        def translated(key: str, field: str, english: str) -> str:
            entry = pack.get(key)
            text = entry.get(field) if isinstance(entry, dict) else None
            return text if isinstance(text, str) and text.strip() else english

        def row(key: str, kind: str, group: str, name: str, spoiler: str | None) -> list[str]:
            at, source = when.get(key, ("", ""))
            if spoiler is not None and spoiler not in shown and not at and key not in met:
                name = "Hidden entry"
            note = notes.get(key, "") if name != "Hidden entry" else ""
            done = bool(at) or key in met
            return [kind, group, name, "yes" if done else "no", at, source if source != "user" else ("you" if at else ""), note, key]

        out = io.StringIO()
        w = csv.writer(out)
        headers = ("type", "group", "name", "done", "done_at", "ticked_by", "my_note", "key")
        w.writerow([interface.get(header) or header for header in headers])
        for checklist in sorted(mode.checklists.values(), key=lambda c: (c.order, c.id)):
            list_name = translated(f"checklist:{checklist.id}", "name", checklist.name)
            for section in checklist.sections:
                section_name = translated(f"section:{checklist.id}/{section.id}", "name", section.name)
                for item in section.items:
                    w.writerow(row(item.key, "checklist", f"{list_name} / {section_name}",
                                   translated(item.key, "name", item.name), item.spoiler or section.spoiler))
        tracked = mode.tracked_keys()
        for marker in sorted(mode.markers.values(), key=lambda m: (m.category, m.name, m.id)):
            if marker.key in tracked:
                category = mode.categories[marker.category]
                group = translated(f"category:{marker.category}", "name", category.name)
                w.writerow(row(marker.key, "marker", group, translated(marker.key, "name", marker.name),
                               marker.spoiler))
        name = f"cairn-{mode.game.id}-{mode.id}.csv"
        return Response(out.getvalue(), media_type="text/csv; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.put(base + "/progress")
    def set_progress(game_id: str, mode_id: str, body: DoneIn, user: User = Depends(current_user)) -> dict:
        mode = get_mode(game_id, mode_id)
        profile = user.profile
        if body.item not in mode.tracked_keys():
            raise HTTPException(400, f"{body.item!r} is not a trackable item in this mode")
        progress.set_done(profile, mode, body.item, body.done)
        if body.done and (item := mode.checklist_items().get(body.item)):
            progress.reveal_at_least(profile, mode, item.spoiler)
        return {**summarise(mode, progress.done(profile, mode)), "reveal": progress.reveal(profile, mode)}

    @app.put(base + "/notes")
    def set_note(game_id: str, mode_id: str, body: NoteIn, user: User = Depends(current_user)) -> dict:
        """The player's own note on an entry or marker (landmarks too); empty text deletes it."""
        mode = get_mode(game_id, mode_id)
        if body.item not in mode.tracked_keys() and body.item not in {m.key for m in mode.markers.values()}:
            raise HTTPException(400, f"{body.item!r} is not an item in this mode")
        text = body.text.strip()
        progress.set_note(user.profile, mode, body.item, text)
        return {"item": body.item, "text": text}

    @app.delete(base + "/progress")
    def reset_progress(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        mode = get_mode(game_id, mode_id)
        profile = user.profile
        progress.reset(profile, mode)
        return {**summarise(mode, set()), "reveal": progress.reveal(profile, mode)}

    @app.put(base + "/settings")
    def set_settings(game_id: str, mode_id: str, body: SettingsIn, user: User = Depends(current_user)) -> dict:
        """Saves the profile's spoiler reveal level and/or the item guide's delivered ingredients.

        Any profile may save settings, including one that can't edit shared markers.
        """
        mode = get_mode(game_id, mode_id)
        profile = user.profile
        out: dict[str, Any] = {}
        # Only a tab from before an upgrade sends this, and its whole map would undo newer counts.
        if body.delivered is not None:
            raise HTTPException(409, "This page is out of date. Reload it and try again.")
        if body.reveal is not None:
            if body.reveal not in mode.spoiler_ids():
                raise HTTPException(400, f"unknown spoiler level {body.reveal!r}")
            progress.set_setting(profile, mode, "reveal", body.reveal)
            out["reveal"] = progress.reveal(profile, mode)
        if body.deliver is not None:
            validate_delivered(mode, body.deliver)
            try:
                merged = progress.merge_delivered(profile, mode, body.deliver)
            except DeliveredError as exc:
                raise HTTPException(400, str(exc))
            out["delivered"] = known_delivered(mode, merged)
        if not out:
            raise HTTPException(400, "nothing to save")
        return out

    def known_delivered(mode: Mode, data: dict[str, dict[str, int]]) -> dict[str, dict[str, int]]:
        """The stored counts that still fit the local guides, so a guide edited since can't
        make the page send back (and have refused) counts for an ingredient that is gone."""
        items = mode.checklist_items()
        docs: dict[str, dict[str, Any]] = {}
        out: dict[str, dict[str, int]] = {}
        for key, marks in data.items():
            item = items.get(key)
            if item is None:
                continue
            checklist = mode.checklists[item.checklist]
            if checklist.id not in docs:
                docs[checklist.id] = guide_doc(mode, checklist) or {"items": {}}
            entry = docs[checklist.id]["items"].get(item.id) or {}
            allowed = {ing["id"]: ing["qty"] for ing in entry.get("ingredients", [])}
            kept = {i: min(n, allowed[i]) for i, n in marks.items() if i in allowed}
            if kept:
                out[key] = kept
        return out

    def validate_delivered(mode: Mode, data: dict[str, dict[str, int]]) -> dict[str, dict[str, int]]:
        """Checks delivered ingredient counts against the mode's items and local guides."""
        try:
            clean = check_delivered(data)
        except DeliveredError as exc:
            raise HTTPException(400, str(exc))
        items = mode.checklist_items()
        docs: dict[str, dict[str, Any]] = {}
        for key, marks in clean.items():
            item = items.get(key)
            if item is None:
                raise HTTPException(400, f"{key!r} is not a checklist item in this mode")
            checklist = mode.checklists[item.checklist]
            if checklist.id not in docs:
                docs[checklist.id] = guide_doc(mode, checklist) or {"items": {}}
            entry = docs[checklist.id]["items"].get(item.id)
            if not entry or not entry.get("ingredients"):
                raise HTTPException(400, f"{key!r} has no guide ingredients")
            allowed = {ing["id"]: ing["qty"] for ing in entry["ingredients"]}
            for ingredient_id, count in marks.items():
                if ingredient_id not in allowed:
                    raise HTTPException(400, f"{key!r} has no ingredient {ingredient_id!r}")
                if count > allowed[ingredient_id]:
                    raise HTTPException(
                        400, f"{key!r}: {ingredient_id!r} count above its quantity {allowed[ingredient_id]}"
                    )
        return clean

    @app.post(base + "/sync/steam")
    def sync_steam(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        mode = get_mode(game_id, mode_id)
        profile = user.profile
        if not can_sync(mode):
            raise HTTPException(400, "this mode has no Steam achievements to sync")
        if not steam_key:
            log.warning("Steam sync requested but STEAM_API_KEY is not set")
            raise HTTPException(400, "Steam sync is not turned on for this server. Whoever runs it can turn it on.")
        steam_id = user.steam_id
        if not steam_id:
            raise HTTPException(400, "link a Steam ID first")
        try:
            result = sync_mode(progress, profile, mode, steam_id, steam_key, steam_fetch)
        except SteamError as exc:
            log.warning("Steam sync %s %s/%s failed: %s", profile, game_id, mode_id, exc)
            raise HTTPException(UPSTREAM_FAILED, str(exc))
        return {**result.to_api(), "summary": summarise(mode, progress.done(profile, mode)),
                "reveal": progress.reveal(profile, mode)}

    @app.post(base + "/sync/save")
    async def sync_save(game_id: str, mode_id: str, request: Request, user: User = Depends(current_user)) -> dict:
        """Import progress from a save file, sent as the raw request body."""
        mode = get_mode(game_id, mode_id)
        if not mode.save_items():
            raise HTTPException(400, "this mode has nothing to import from a save")
        if not saves.available(mode.save_format()):
            raise HTTPException(400, "save import is not set up on the server")
        length = request.headers.get("content-length")
        limit = saves.max_bytes(mode.save_format())
        if length is not None and (not length.isdigit() or int(length) > limit):
            raise HTTPException(413, "that file is too big to be a save")
        data = await request.body()
        if len(data) > limit:
            raise HTTPException(413, "that file is too big to be a save")
        profile = user.profile
        try:
            # The browser sends the file's name: some formats tell modes apart by it.
            # Also in the query string, in case a proxy drops the custom header.
            name = (request.headers.get("x-save-name") or request.query_params.get("name") or "")[:200]
            # The browser's time zone, so a save's local timestamp can be stored in UTC.
            tz = request.query_params.get("tz", "")
            tz_offset = int(tz) if re.fullmatch(r"-?\d{1,4}", tz) else None
            result = saves.import_save(progress, profile, mode, data, name, tz_offset)
        except saves.SaveError as exc:
            raise HTTPException(400, str(exc))
        return {**result, "summary": summarise(mode, progress.done(profile, mode)),
                "reveal": progress.reveal(profile, mode)}

    # ---- OneDrive ----

    def need_drive() -> od.OneDrive:
        if drive is None:
            raise HTTPException(400, "OneDrive sync is not set up on the server: set CAIRN_ONEDRIVE_CLIENT_ID")
        return drive

    @app.get("/api/onedrive")
    def onedrive_status(user: User = Depends(current_user)) -> dict:
        if drive is None:
            return {"enabled": False}
        return {"enabled": True, **drive.status(user.profile)}

    @app.delete("/api/onedrive")
    def onedrive_disconnect(user: User = Depends(current_user)) -> dict:
        need_drive().disconnect(user.profile)
        return drive.status(user.profile)

    @app.put(base + "/onedrive")
    def set_onedrive_link(game_id: str, mode_id: str, body: OneDriveLinkIn, user: User = Depends(current_user)) -> dict:
        mode = get_mode(game_id, mode_id)
        d = need_drive()
        if not mode.save_items():
            raise HTTPException(400, "this mode has nothing to import from a save")
        if not (body.folder or "").strip():
            d.unlink(user.profile, game_id, mode_id)
            return {"onedrive": None}
        if d.account(user.profile) is None:
            raise HTTPException(400, "connect OneDrive first")
        try:
            link = d.set_link(user.profile, game_id, mode_id, body.folder, body.file or "", body.tz)
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        return {"onedrive": link.to_api()}

    @app.post(base + "/sync/onedrive")
    def sync_onedrive_now(game_id: str, mode_id: str, user: User = Depends(current_user)) -> dict:
        """Fetch the linked save now and import it, changed or not."""
        mode = get_mode(game_id, mode_id)
        d = need_drive()
        if not saves.available(mode.save_format()):
            raise HTTPException(400, "save import is not set up on the server")
        link = d.link(user.profile, game_id, mode_id)
        if link is None:
            raise HTTPException(400, "pick a OneDrive folder and file first")
        try:
            result = onedrive_import(link, mode, force=True)
        except od.OneDriveError as exc:
            log.warning("OneDrive check %s %s/%s failed: %s", user.profile, game_id, mode_id, exc)
            raise HTTPException(UPSTREAM_FAILED, str(exc))
        except saves.SaveError as exc:
            raise HTTPException(400, str(exc))
        return {**result, "summary": summarise(mode, progress.done(user.profile, mode)),
                "reveal": progress.reveal(user.profile, mode),
                "onedrive": d.link(user.profile, game_id, mode_id).to_api()}

    @app.post(base + "/markers", status_code=201)
    def add_marker(game_id: str, mode_id: str, body: MarkerIn, user: User = Depends(current_user)) -> dict:
        require_editing(user)
        mode = get_mode(game_id, mode_id)
        try:
            marker = store.add_marker(mode, **body.model_dump())
        except (KeyError, ValueError) as exc:
            raise HTTPException(400, str(exc).strip("'\""))
        return marker.to_api()

    @app.patch(base + "/markers/{category}/{marker_id}")
    def edit_marker(
        game_id: str, mode_id: str, category: str, marker_id: str, body: MarkerPatch, user: User = Depends(current_user)
    ) -> dict:
        require_editing(user)
        mode = get_mode(game_id, mode_id)
        try:
            marker = store.update_marker(
                mode, f"marker:{category}/{marker_id}", **body.model_dump(exclude_unset=True)
            )
        except LookupError:
            raise HTTPException(404, "no such marker")
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        return marker.to_api()

    @app.delete(base + "/markers/{category}/{marker_id}", status_code=204)
    def delete_marker(
        game_id: str, mode_id: str, category: str, marker_id: str, user: User = Depends(current_user)
    ) -> None:
        require_editing(user)
        mode = get_mode(game_id, mode_id)
        try:
            store.delete_marker(mode, f"marker:{category}/{marker_id}")
        except LookupError:
            raise HTTPException(404, "no such marker")

    def index_html() -> str:
        """The page with ?v=<hash of every file it loads> on their URLs: a CDN that replaces
        no-cache with a max-age (Cloudflare does, for .js and .css) would otherwise mix old
        files into a new page."""
        modules = sorted((web_dir / "next" / "js").rglob("*.js"))
        files = sorted(p for p in (web_dir / "next").rglob("*") if p.is_file())
        files += [web_dir / name for name in (
            "icons.js", "i18n.js", "where.js", "themes.js", "guide.js",
            "vendor/leaflet/leaflet.css", "vendor/leaflet/leaflet.js")]
        digest = hashlib.sha256()
        for path in files:
            digest.update(path.relative_to(web_dir).as_posix().encode() + b"\0" + path.read_bytes())
        v = digest.hexdigest()[:12]
        html = (web_dir / "next" / "index.html").read_text(encoding="utf-8")
        html = re.sub(r'((?:href|src)="/[^"?]+\.(?:js|css))"', rf'\1?v={v}"', html)
        # Modules import each other by relative path; the map versions those without touching them.
        urls = ["/" + p.relative_to(web_dir).as_posix() for p in modules]
        imports = json.dumps({"imports": {url: f"{url}?v={v}" for url in urls}})
        return html.replace('<script type="module"',
                            f'<script type="importmap">{imports}</script>\n  <script type="module"', 1)

    @app.get("/")
    def index() -> HTMLResponse:
        return HTMLResponse(index_html())

    # Where the UI was served while it was being built; the browser keeps the #game/mode.
    @app.get("/next")
    @app.get("/next/")
    def next_redirect() -> RedirectResponse:
        return RedirectResponse("/", status_code=307)

    app.mount("/", StaticFiles(directory=web_dir), name="web")
    return app
