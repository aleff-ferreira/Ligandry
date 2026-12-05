"""The installer follows Settings, Network (wave 3, N017).

Settings, Network holds a proxy (with its password), a no-proxy list, a certificate file and Work offline. The API's own lookups obeyed them
(tests/test_fx_b9_settings.py) but the installer did not: its Python downloader, its probes and the uv, micromamba, git and curl it starts
used the process environment as it was, so a person behind a proxy that re-signs secure connections could set everything in Settings and
still see every download fail. Nothing here touches the network: the "download" is a local HTTP server on 127.0.0.1, the "proxy" is a local
recorder, and the "secure site" is a local HTTPS server with a certificate made for the test.
"""

import base64
import hashlib
import http.server
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import types
import urllib.request
from pathlib import Path

import pytest

from ligandry import settings
from ligandry.installer import jobs as install_jobs
from ligandry.installer.download import Downloader
from ligandry.installer.errors import InstallError
from ligandry.installer.messages import error_object
from ligandry.installer.probes import HostProbes
from ligandry.installer.state import Prefix
from ligandry.installer.steps import run_streaming, subprocess_env
from ligandry.messages import load
from ligandry.paths import get_data

BODY = b"a pinned release, as a few bytes\n"
PROXY_VARIABLES = ("HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "ALL_PROXY", "all_proxy",
                   "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO")


@pytest.fixture(autouse=True)
def nothing_leaves_this_computer(monkeypatch):
    """These tests are about code that must NOT reach a real host: a connection to anything but this computer is refused here, so a test run
    against code that ignores the proxy fails by name and never sends a request (a probe once asked api.github.com for its rate limit)."""
    real = socket.create_connection

    def guarded(address, *args, **kwargs):
        if address[0] not in ("127.0.0.1", "localhost", "::1"):
            raise AssertionError(f"a test tried to connect to {address[0]}:{address[1]}")
        return real(address, *args, **kwargs)

    monkeypatch.setattr(socket, "create_connection", guarded)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Recorder:
    """A local server that records every request it is asked (the method, the target and the headers) and answers `body`; a CONNECT is refused."""

    def __init__(self, body: bytes = BODY, tls=None) -> None:
        self.requests = []
        self.body = body
        recorder = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):            # noqa: D102  silent
                pass

            def serve(self):
                recorder.requests.append((self.command, self.path, dict(self.headers)))
                self.send_response(200)
                self.send_header("Content-Length", str(len(recorder.body)))
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(recorder.body)

            do_GET = do_HEAD = serve

            def do_CONNECT(self):
                recorder.requests.append((self.command, self.path, dict(self.headers)))
                self.send_error(403)

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        if tls:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(*tls)
            self.httpd.socket = context.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    @property
    def url(self) -> str:
        return f"127.0.0.1:{self.port}"

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def server(tmp_path, monkeypatch):
    for name in PROXY_VARIABLES:                          # the test's own environment is no part of what these check
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    started = []

    def make(body: bytes = BODY, tls=None) -> Recorder:
        started.append(Recorder(body, tls))
        return started[-1]

    yield make
    for each in started:
        each.close()


def fetch(url: str, dest: Path, body: bytes = BODY) -> Path:
    return Downloader(attempts=1, delay_scale=0).fetch(url, dest, sha256=sha(body), size=len(body))


# ---- the Python downloader ------------------------------------------------------------------------------------------------------------
def test_a_download_goes_through_the_proxy_of_settings_with_its_credentials(tmp_path, server):
    proxy = server()
    settings.apply({"network": {"proxy_url": f"http://{proxy.url}"}}, secrets={"proxy_auth": "user:pa55"})
    assert fetch("http://downloads.example.test/tool.bin", tmp_path / "tool.bin").read_bytes() == BODY
    [(method, target, headers)] = proxy.requests                      # the request reached the proxy, whole, as a proxy is asked
    assert (method, target) == ("GET", "http://downloads.example.test/tool.bin")
    assert base64.b64decode(headers["Proxy-Authorization"].split()[1]) == b"user:pa55"


def test_a_host_on_the_no_proxy_list_is_reached_directly(tmp_path, server):
    origin, proxy = server(), server(b"the proxy must not be asked")
    settings.apply({"network": {"proxy_url": f"http://{proxy.url}", "no_proxy": "127.0.0.1"}})
    assert fetch(f"http://{origin.url}/tool.bin", tmp_path / "tool.bin").read_bytes() == BODY
    assert [r[:2] for r in origin.requests] == [("GET", "/tool.bin")] and proxy.requests == []


def test_without_a_proxy_in_settings_the_environment_is_still_what_it_was(tmp_path, server, monkeypatch):
    origin, proxy = server(), server(b"from the environment")
    monkeypatch.setenv("http_proxy", f"http://{proxy.url}")
    monkeypatch.setattr(urllib.request, "_opener", None)                 # urlopen builds its opener (and reads the environment) once per process
    assert fetch("http://downloads.example.test/tool.bin", tmp_path / "tool.bin", b"from the environment").read_bytes() == b"from the environment"
    assert [r[1] for r in proxy.requests] == ["http://downloads.example.test/tool.bin"] and origin.requests == []


@pytest.mark.skipif(shutil.which("openssl") is None, reason="the test makes its own certificate with the openssl program")
def test_the_certificate_file_of_settings_is_trusted_by_the_downloader(tmp_path, server):
    key, cert = tmp_path / "key.pem", tmp_path / "cert.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(cert), "-days", "1", "-subj", "/CN=localhost",
                    "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], check=True, capture_output=True)
    secure = server(tls=(str(cert), str(key)))
    url = f"https://{secure.url}/tool.bin"
    with pytest.raises(InstallError) as refused:                      # a certificate nobody trusts
        fetch(url, tmp_path / "first.bin")
    assert refused.value.code == "E_TLS"
    settings.apply({"network": {"ca_file": str(cert)}})               # the person chose it in Settings, Network
    assert fetch(url, tmp_path / "second.bin").read_bytes() == BODY


def test_work_offline_refuses_a_download_before_anything_is_sent(tmp_path, server):
    origin = server()
    settings.apply({"network": {"work_offline": True}})
    url = f"http://{origin.url}/tool.bin"
    with pytest.raises(InstallError) as refused:
        Downloader(attempts=5, delay_scale=0).fetch(url, tmp_path / "tool.bin", sha256=sha(BODY), size=len(BODY))
    err = refused.value
    assert err.code == "E_OFFLINE" and not err.retryable and origin.requests == [] and not (tmp_path / "tool.bin.part").exists()
    assert err.data["host"] == "127.0.0.1" and [f["to"] for f in err.fixes] == ["/settings/network"]
    words = error_object(err.code, component="AutoDock-GPU", **err.data)
    api = load()
    assert words["title"] == api.text("errors.E_OFFLINE.work_offline.title")                        # the words the API says for the same refusal
    assert api.text("errors.E_OFFLINE.work_offline.cause") in words["cause"] and words["severity"] == "blocker"
    assert "AutoDock-GPU" in words["cause"] and "127.0.0.1" in words["cause"]
    (tmp_path / "cached.bin").write_bytes(BODY)                                                      # a verified file that is already here is no download
    assert Downloader(delay_scale=0).fetch(url, tmp_path / "cached.bin", sha256=sha(BODY), size=len(BODY)) == tmp_path / "cached.bin"
    assert origin.requests == []


# ---- the programs the installer starts (uv, micromamba, git, curl) -------------------------------------------------------------------------
def test_the_programs_the_installer_starts_get_the_standard_variables_of_settings(tmp_path, server, monkeypatch):
    prefix = Prefix(tmp_path / "prefix")
    quiet = subprocess_env(prefix)
    assert not [name for name in PROXY_VARIABLES if name in quiet]                                  # nothing is set: nothing is added
    monkeypatch.setenv("HTTPS_PROXY", "http://from-the-environment.example.test")
    assert subprocess_env(prefix)["HTTPS_PROXY"] == "http://from-the-environment.example.test"      # ... and a program keeps what the environment gave it
    ca = tmp_path / "ca.pem"
    ca.write_text("a certificate file the person chose\n")
    settings.apply({"network": {"proxy_url": "http://proxy.example.test:3128", "no_proxy": "localhost, .internal.example", "ca_file": str(ca)}},
                   secrets={"proxy_auth": "user:pa55"})
    env = subprocess_env(prefix)
    assert {env[name] for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")} == {"http://user:pa55@proxy.example.test:3128"}
    assert env["NO_PROXY"] == env["no_proxy"] == "localhost,.internal.example"
    assert {env[name] for name in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO")} == {str(ca)}
    assert subprocess_env(prefix, {"HTTPS_PROXY": "http://the-step.example.test"})["HTTPS_PROXY"] == "http://the-step.example.test"      # a step's own wins
    seen = []
    code, _ = run_streaming([sys.executable, "-c", "import os; print(os.environ['https_proxy'], os.environ['REQUESTS_CA_BUNDLE'])"], cwd=None, env=env,
                            on_line=lambda stream, text: seen.append(text), cancel=threading.Event())
    assert code == 0 and seen == [f"http://user:pa55@proxy.example.test:3128 {ca}"]                 # a child really has them
    settings.apply({"network": {"ca_file": None}})
    assert "SSL_CERT_FILE" not in subprocess_env(prefix) and subprocess_env(prefix)["HTTPS_PROXY"] == "http://user:pa55@proxy.example.test:3128"


def test_a_certificate_file_that_is_gone_sets_nothing(tmp_path, server):
    settings.apply({"network": {"ca_file": str(tmp_path / "gone.pem")}})
    assert "SSL_CERT_FILE" not in subprocess_env(Prefix(tmp_path / "prefix"))


# ---- the probes of the preflight ------------------------------------------------------------------------------------------------------------
def test_the_probes_go_through_the_proxy_of_settings(tmp_path, server):
    proxy = server()
    settings.apply({"network": {"proxy_url": f"http://{proxy.url}"}})
    probes = HostProbes(types.SimpleNamespace(os="linux", arch="x86_64"))
    assert probes.network(["downloads.example.test"], timeout=3.0)["downloads.example.test"]["ok"] is False     # the stand-in proxy refuses every tunnel
    assert probes.github_rate_limit(timeout=3.0) is None and probes.speed() is None
    assert [target for method, target, _ in proxy.requests if method == "CONNECT"] == ["downloads.example.test:443", "api.github.com:443", "github.com:443"]


# ---- the install job is its own process ----------------------------------------------------------------------------------------------------
def test_the_job_process_is_given_the_data_folder_of_the_server_that_holds_the_settings(tmp_path, monkeypatch):
    """The settings file is in the data folder, and the job resolves it from its environment: a prefix chosen in the browser is not the server's, so
    the job would look for it in another folder than the server wrote it."""
    server_prefix = tmp_path / "server-prefix"
    (server_prefix).mkdir()
    (server_prefix / "ligandry.db").write_bytes(b"")                      # this prefix holds the data (an install from before the folders were separate)
    monkeypatch.setenv("LIGANDRY_HOME", str(server_prefix))
    monkeypatch.delenv("LIGANDRY_DATA", raising=False)
    assert get_data() == server_prefix
    seen = {}

    class Gone:
        returncode = 1

        def poll(self):
            return 1

    monkeypatch.setattr(install_jobs.subprocess, "Popen", lambda cmd, **kwargs: seen.update(kwargs) or Gone())
    monkeypatch.setattr(install_jobs, "START_TIMEOUT_S", 0.2)
    chosen = Prefix(tmp_path / "chosen in the browser")
    chosen.install_dir.mkdir(parents=True)
    with pytest.raises(InstallError):
        install_jobs.InstallJobs(chosen)._spawn("abc123", chosen.job_file("abc123"))
    assert seen["env"]["LIGANDRY_HOME"] == str(chosen.root) and seen["env"]["LIGANDRY_DATA"] == str(server_prefix)
