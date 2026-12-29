"""The satellite's settings and pairing, kept in one file in the user's profile.

Like the local agent (TDR 0011), the device token lives only here; the server keeps its hash.
"""

from __future__ import annotations

import json
import os
import platform
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

import httpx

from . import __version__
from .pc import DEFAULT_APPS

#: Piper voices per language (TDR 0030). Piper has no Croatian voice; the Serbian one speaks
#: Croatian text once it is written in Cyrillic (see speakable.to_cyrillic).
DEFAULT_VOICES = {
    "nl": "nl_NL-ronnie-medium",
    # A calm British man (M50): the butler-like voice that suits the assistant's manner.
    "en": "en_GB-alan-medium",
    "hr": "sr_RS-serbski_institut-medium",
}
#: Earlier default voices: a config that still has one gets today's default for that language.
OLD_DEFAULT_VOICES = {"en": {"en_US-lessac-medium"}}


def home() -> Path:
    """Folder for the config file, voices and the voiceprint."""
    return Path(os.environ.get("ACC_VOICE_HOME", Path.home() / ".acc-voice"))


@dataclass
class Config:
    server_url: str | None = None
    token: str | None = None
    device_id: str | None = None
    device_name: str | None = None
    wake_word: str = "Jarvis"
    #: Language used when a request is too short to tell.
    default_language: str = "nl"
    voices: dict[str, str] = field(default_factory=lambda: dict(DEFAULT_VOICES))
    #: Speech recognition model (onnx-asr name); Parakeet v3 knows NL, EN and HR.
    asr_model: str = "nemo-parakeet-tdt-0.6b-v3"
    #: Part of the microphone's name, or None for the system default.
    microphone: str | None = None
    #: Minimum loudness of speech (0..1). Lower it for quiet microphones; see `test-mic`.
    mic_level: float = 0.004
    #: Interrupting while it speaks (M50): the wake word or "stop" cuts a reply short.
    barge_in: bool = True
    #: How loud speech must be to interrupt; above the reply heard from the speakers. With a
    #: headset it can be as low as mic_level; raise it if the satellite interrupts itself.
    barge_in_level: float = 0.02
    #: Voice ID threshold: how alike a voice must be to the owner's (about -1..1).
    voice_id_threshold: float = 0.3
    #: Apps "open …" may start: spoken name → program, file or URL (TDR 0031). Only these.
    apps: dict[str, str] = field(default_factory=lambda: dict(DEFAULT_APPS))

    @property
    def paired(self) -> bool:
        return bool(self.server_url and self.token)


def config_path() -> Path:
    return Path(os.environ.get("ACC_VOICE_CONFIG", home() / "config.json"))


def load() -> Config:
    path = config_path()
    if not path.exists():
        return Config()
    data = json.loads(path.read_text(encoding="utf-8"))
    known = {k: v for k, v in data.items() if k in Config.__dataclass_fields__}
    config = Config(**known)
    # Languages added later get their default voice; an old default voice becomes today's.
    chosen = {
        lang: name
        for lang, name in config.voices.items()
        if name not in OLD_DEFAULT_VOICES.get(lang, set())
    }
    config.voices = {**DEFAULT_VOICES, **chosen}
    return config


def save(config: Config) -> Path:
    """Writes atomically; on Linux and macOS only the owner can read the file."""
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(asdict(config), indent=2) + "\n", encoding="utf-8")
    if sys.platform != "win32":
        os.chmod(tmp, 0o600)
    tmp.replace(path)
    return path


def device_platform() -> str:
    return {"win32": "win32", "darwin": "darwin", "linux": "linux"}.get(sys.platform, "other")


class PairingError(Exception):
    pass


def pair(server_url: str, code: str, name: str | None = None, *, client=None) -> Config:
    """Redeems a one-time code from Settings → Devices and returns the paired config."""
    base = server_url.rstrip("/")
    body = {
        "code": code,
        "name": (name or platform.node() or "Voice satellite")[:64],
        "platform": device_platform(),
        "kind": "voice",
    }
    http = client or httpx.Client(timeout=15)
    try:
        # The header is the Command Center's CSRF check for requests without a session.
        res = http.post(f"{base}/api/v1/devices/pair", json=body, headers={"x-acc-request": "1"})
    except httpx.HTTPError as exc:
        raise PairingError(f"Could not reach {base}: {exc}") from exc
    data = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
    if res.status_code != 201:
        message = (data.get("error") or {}).get("message") or f"HTTP {res.status_code}"
        raise PairingError(f"Pairing failed: {message}")
    config = load()
    config.server_url = base
    config.token = data["token"]
    config.device_id = data["device"]["id"]
    config.device_name = data["device"]["name"]
    return config


def connect_url(server_url: str) -> str:
    """The WebSocket address of the voice endpoint, on the same origin as the app."""
    if server_url.startswith("https://"):
        base = "wss://" + server_url[len("https://") :]
    elif server_url.startswith("http://"):
        base = "ws://" + server_url[len("http://") :]
    else:
        raise ValueError("The server address must start with http:// or https://")
    return base.rstrip("/") + "/api/v1/voice/connect"


VERSION = __version__
