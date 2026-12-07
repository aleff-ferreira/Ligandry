"""`GET /api/settings`, `PUT /api/settings` (UX_SPEC 7.4; API_CONTRACT 4.23).

The document is the one of 4.23, field for field. `PUT` takes a partial document (JSON merge patch: a `null` resets a
value to its default) and answers with the full document; `If-Match` against `etag` guards against two tabs writing
over each other (412 with the current document under `current`). Secrets are write-only: `network.github_token` is
accepted and never returned (`network.github_token_set` says one is stored), and so is the password of a proxy: it is
taken out of `network.proxy_url` (`http://user:password@host:port`), kept with the secrets, and the address comes back
without it (`network.proxy_auth_set` says one is stored). Turning `advanced.lan_access` on returns `lan_token` once, in
that response only (SEC-1). Policies live at `/api/settings/policies` (B3, plan.py).
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Header, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import settings as store
from ..messages import load as load_messages
from . import machine
from .errors import LigandryError

router = APIRouter(prefix="/api/settings", tags=["settings"])

Theme = Literal["auto", "dark", "light"]
Layout = Literal["guided", "workbench"]
Home = Literal["next_step", "bridge"]
Density = Literal["comfortable", "compact"]
Motion = Literal["auto", "reduce"]
LogLevel = Literal["info", "debug"]


# ---- the document ----------------------------------------------------------------------------------------------------------------
class Appearance(BaseModel):
    theme: Theme
    layout: Layout
    home: Home
    density: Density
    motion: Motion
    text_size_pct: int = Field(ge=85, le=150)
    patterns: bool
    more_contrast: bool
    single_key_shortcuts: bool


class Detected(BaseModel):
    """What the computer has, with its source, so the page never shows an assumed machine (7.4 Computer)."""
    gpus: List[machine.GpuInfo]
    threads: int
    source: str


class Computer(BaseModel):
    gpus_allowed: List[str] = Field(description="GPU ids (GpuInfo.id); empty means every detected GPU")
    cpu_thread_limit: int = Field(ge=1)
    detected: Detected


class UploadRoot(BaseModel):
    id: str
    path: str
    label: str


class Storage(BaseModel):
    """The install, data and cache folders are documented fields of 4.23 (read-only here; the installer moves them)."""
    prefix: str
    data_dir: str
    cache_dir: str
    upload_roots: List[UploadRoot]


class Mirrors(BaseModel):
    github: Optional[str] = None
    pypi: Optional[str] = None
    conda: Optional[str] = None
    python: Optional[str] = None


class NetworkSettings(BaseModel):
    proxy_url: Optional[str] = Field(None, description="the proxy address without its credentials, which are write-only")
    no_proxy: Optional[str] = None
    ca_file: Optional[str] = None
    mirrors: Mirrors
    github_token_set: bool = Field(description="a token is stored; the token itself is never returned")
    proxy_auth_set: bool = Field(description="a proxy user name and password are stored; they are never returned")
    work_offline: bool


class Send(BaseModel):
    feature: str
    what: str


class Privacy(BaseModel):
    pdb_fetch: bool
    msa_server: bool
    update_checks: Literal["manual"]
    model_downloads: bool
    compound_lookup: bool = Field(description="a compound name, CAS number or CID may be sent to PubChem when you look it up")
    sends: List[Send] = Field(description="every feature that contacts a host and the exact thing it sends")


class Advanced(BaseModel):
    expert_controls: bool
    lan_access: bool
    port: int = Field(ge=1024, le=65535)
    background_at_login: bool
    log_level: LogLevel
    allow_server_paths: bool


class About(BaseModel):
    version: str
    licences_url: str
    citations: List[Dict[str, Any]]


class SettingsDoc(BaseModel):
    appearance: Appearance
    computer: Computer
    storage: Storage
    network: NetworkSettings
    privacy: Privacy
    advanced: Advanced
    about: About
    not_applied: Dict[str, str] = Field(description="the settings that are stored and shown but that nothing in this version reads, by dotted path "
                                                    "(`privacy.model_downloads`), each with one plain sentence saying so: the page keeps their "
                                                    "controls disabled and prints the sentence beside them (UX_SPEC 0.6)")
    updated_at: str
    etag: str


class SettingsPutOut(SettingsDoc):
    lan_token: Optional[str] = Field(None, description="present (not null) only in the response that turned LAN access "
                                                       "on; never returned again (SEC-1)")


# ---- the patch (every field optional; unknown fields are refused) -----------------------------------------------------------------
class _Partial(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AppearancePatch(_Partial):
    theme: Optional[Theme] = None
    layout: Optional[Layout] = None
    home: Optional[Home] = None
    density: Optional[Density] = None
    motion: Optional[Motion] = None
    text_size_pct: Optional[int] = Field(None, ge=85, le=150)
    patterns: Optional[bool] = None
    more_contrast: Optional[bool] = None
    single_key_shortcuts: Optional[bool] = None


class ComputerPatch(_Partial):
    gpus_allowed: Optional[List[str]] = None
    cpu_thread_limit: Optional[int] = Field(None, ge=1)


class StoragePatch(_Partial):
    upload_roots: Optional[List[UploadRoot]] = None


class MirrorsPatch(_Partial):
    github: Optional[str] = None
    pypi: Optional[str] = None
    conda: Optional[str] = None
    python: Optional[str] = None


class NetworkPatch(_Partial):
    proxy_url: Optional[str] = Field(None, description="`http://[user[:password]@]host[:port]`; the credentials are taken out and "
                                                       "kept write-only, and a blank value or `null` clears the proxy with them")
    no_proxy: Optional[str] = None
    ca_file: Optional[str] = None
    mirrors: Optional[MirrorsPatch] = None
    github_token: Optional[str] = Field(None, description="write-only; an empty string clears the stored token")
    work_offline: Optional[bool] = None

    @field_validator("proxy_url")
    @classmethod
    def _an_http_proxy(cls, value: Optional[str]) -> Optional[str]:
        if value is None or not value.strip():
            return None
        try:
            store.split_proxy_url(value)
        except store.ProxyUrlError as exc:
            raise ValueError(str(exc)) from None          # the text may hold a password: only the rule is named
        return value.strip()


class PrivacyPatch(_Partial):
    pdb_fetch: Optional[bool] = None
    msa_server: Optional[bool] = None
    update_checks: Optional[Literal["manual"]] = None
    model_downloads: Optional[bool] = None
    compound_lookup: Optional[bool] = None


class AdvancedPatch(_Partial):
    expert_controls: Optional[bool] = None
    lan_access: Optional[bool] = None
    port: Optional[int] = Field(None, ge=1024, le=65535)
    background_at_login: Optional[bool] = None
    log_level: Optional[LogLevel] = None
    allow_server_paths: Optional[bool] = None


class SettingsPatch(_Partial):
    appearance: Optional[AppearancePatch] = None
    computer: Optional[ComputerPatch] = None
    storage: Optional[StoragePatch] = None
    network: Optional[NetworkPatch] = None
    privacy: Optional[PrivacyPatch] = None
    advanced: Optional[AdvancedPatch] = None


# ---- routes -----------------------------------------------------------------------------------------------------------------------
def _detected() -> Dict[str, Any]:
    info = machine.cached_system().info
    return {"gpus": [g.model_dump() for g in machine.gpu_infos(info)], "threads": info.cpu_affinity or info.cpu_count,
            "source": "sched_getaffinity" if info.cpu_affinity else "os.cpu_count"}


def not_applied_words() -> Dict[str, str]:
    """`{setting: one plain sentence}` for every setting that is stored and shown but read by nothing (`settings.NOT_APPLIED`; its own text is
    for the developer). The words are the catalogue's, `ui.settings.not_applied.<setting with the dots as underscores>`."""
    cat = load_messages()
    return {leaf: cat.text("ui.settings.not_applied." + leaf.replace(".", "_")) for leaf in store.NOT_APPLIED}


def _document() -> Dict[str, Any]:
    return {**store.document(detected=_detected()), "not_applied": not_applied_words()}


@router.get("", response_model=SettingsDoc)
def get_settings(response: Response) -> Dict[str, Any]:
    doc = _document()
    response.headers["ETag"] = doc["etag"]
    return doc


@router.put("", response_model=SettingsPutOut)
def put_settings(body: SettingsPatch, response: Response, if_match: Optional[str] = Header(None)) -> Dict[str, Any]:
    """A partial document (JSON merge patch). 412 when `If-Match` is not the current `etag`; 422 on a bad value."""
    patch = body.model_dump(exclude_unset=True)
    secrets: Dict[str, Optional[str]] = {}
    network = patch.get("network")
    if isinstance(network, dict) and "github_token" in network:
        secrets["github_token"] = network.pop("github_token")
    if isinstance(network, dict) and "proxy_url" in network:
        # Writing the address replaces the credentials with the ones it carries (none clears them): a password never
        # follows an address it was not typed with. The address is kept without them, the password with the secrets.
        address, credentials = (store.split_proxy_url(network["proxy_url"]) if network["proxy_url"] else (None, None))
        network["proxy_url"] = address
        secrets["proxy_auth"] = credentials
    try:
        _, lan_token = store.apply(patch, if_match=if_match, secrets=secrets)
    except store.EtagMismatch as exc:
        raise LigandryError(412, "E_PRECONDITION", "Settings changed since this page loaded.",
                            cause=f"The page sent If-Match {store.normalise_etag(if_match)}; the current version is {exc.current}.",
                            effect="Nothing was changed.", current=_document())
    doc = _document()
    response.headers["ETag"] = doc["etag"]
    return {**doc, "lan_token": lan_token}
