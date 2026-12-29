"""Computer commands the satellite carries out itself (TDR 0031).

Only the actions in this file, recognised from fixed phrases in Dutch, English and Croatian:
volume, media keys, opening an app the owner listed in the settings, and locking the screen.
Each is reported to the Command Center for the audit log.
"""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass

from .text import _fold

#: Apps that "open …" may start, until the owner sets their own list (name → program or URL).
DEFAULT_APPS = {
    "rekenmachine": "calc.exe",
    "calculator": "calc.exe",
    "kalkulator": "calc.exe",
    "kladblok": "notepad.exe",
    "notepad": "notepad.exe",
    "verkenner": "explorer.exe",
    "explorer": "explorer.exe",
}


@dataclass(frozen=True)
class PcCommand:
    action: str
    #: Volume in percent (volume_set) or the app name (open_app).
    value: int | str | None = None


_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "volume_set",
        re.compile(
            r"^(?:zet |set |postavi )?(?:het |the )?(?:volume|geluid|glasnocu|glasnoca)"
            r"(?: op| to| na)? (?P<n>\d{1,3})(?: ?(?:procent|percent|posto|%))?$"
        ),
    ),
    (
        "volume_up",
        re.compile(
            r"^(?:zet (?:het )?(?:geluid|volume) )?harder$|^(?:volume|geluid) (?:omhoog|harder)$|"
            r"^louder$|^(?:turn (?:it|the volume) up|volume up)$|^(?:glasnije|pojacaj(?: zvuk)?)$"
        ),
    ),
    (
        "volume_down",
        re.compile(
            r"^(?:zet (?:het )?(?:geluid|volume) )?zachter$|^(?:volume|geluid) (?:omlaag|zachter)$|"
            r"^quieter$|^(?:turn (?:it|the volume) down|volume down)$|^(?:tise|stisaj(?: zvuk)?)$"
        ),
    ),
    (
        "mute",
        re.compile(
            r"^(?:geluid uit|dempen|demp (?:het )?geluid|mute|mute (?:the )?sound|"
            r"utisaj|iskljuci zvuk)$"
        ),
    ),
    (
        "play_pause",
        re.compile(
            r"^(?:pauze|pauzeer|speel af|afspelen|verder spelen|ga verder|pause|play|resume|"
            r"pauza|pusti|nastavi)(?: de muziek| (?:the )?music| muziku)?$"
        ),
    ),
    (
        "next_track",
        re.compile(r"^(?:volgende|next|skip|sljedeca)(?: nummer| liedje| song| track| pjesma)?$"),
    ),
    (
        "previous_track",
        re.compile(r"^(?:vorige|previous|prethodna)(?: nummer| liedje| song| track| pjesma)?$"),
    ),
    (
        "lock_screen",
        re.compile(
            r"^(?:vergrendel|lock|zakljucaj)(?: (?:de|het|mijn|the|my))?"
            r"(?: (?:computer|scherm|screen|pc|zaslon|racunalo))?$"
        ),
    ),
]

_OPEN = re.compile(r"^(?:open|start|launch|otvori|pokreni)(?: (?:de|het|the))? (?P<app>.+)$")


def parse(request: str, apps: dict[str, str]) -> PcCommand | None:
    """The computer command a request is, or None (then it goes to the Command Center)."""
    said = re.sub(r"[^\w\s%]", " ", _fold(request))
    said = re.sub(r"\s+", " ", said).strip()
    for action, pattern in _PATTERNS:
        match = pattern.match(said)
        if match:
            if action == "volume_set":
                return PcCommand(action, max(0, min(100, int(match.group("n")))))
            return PcCommand(action)
    opened = _OPEN.match(said)
    if opened:
        wanted = opened.group("app").replace(" ", "")
        for name in apps:
            if _fold(name).replace(" ", "") == wanted:
                return PcCommand("open_app", name)
    return None


_DONE = {
    "nl": {
        "volume_set": "Volume op {value} procent.",
        "volume_up": "Harder.",
        "volume_down": "Zachter.",
        "mute": "Geluid aan of uit.",
        "play_pause": "",
        "next_track": "",
        "previous_track": "",
        "open_app": "{value} wordt geopend.",
        "lock_screen": "",
        "failed": "Dat lukte niet op deze computer.",
    },
    "en": {
        "volume_set": "Volume at {value} percent.",
        "volume_up": "Louder.",
        "volume_down": "Quieter.",
        "mute": "Sound toggled.",
        "play_pause": "",
        "next_track": "",
        "previous_track": "",
        "open_app": "Opening {value}.",
        "lock_screen": "",
        "failed": "That did not work on this computer.",
    },
    "hr": {
        "volume_set": "Glasnoća na {value} posto.",
        "volume_up": "Glasnije.",
        "volume_down": "Tiše.",
        "mute": "Zvuk uključen ili isključen.",
        "play_pause": "",
        "next_track": "",
        "previous_track": "",
        "open_app": "Otvaram {value}.",
        "lock_screen": "",
        "failed": "To nije uspjelo na ovom računalu.",
    },
}


def done_sentence(command: PcCommand, language: str, ok: bool) -> str:
    """What to say afterwards; empty for media keys and locking, where silence is better."""
    texts = _DONE.get(language, _DONE["en"])
    if not ok:
        return texts["failed"]
    return texts[command.action].format(value=command.value)


# ── Carrying them out (Windows) ─────────────────────────────────────────────────────────────

_KEYS = {
    "volume_up": 0xAF,
    "volume_down": 0xAE,
    "mute": 0xAD,
    "play_pause": 0xB3,
    "next_track": 0xB0,
    "previous_track": 0xB1,
}


def _press(key: int, times: int = 1) -> None:
    import ctypes

    user32 = ctypes.windll.user32  # type: ignore[attr-defined]
    for _ in range(times):
        user32.keybd_event(key, 0, 0, 0)
        user32.keybd_event(key, 0, 2, 0)  # key up


def execute(command: PcCommand, apps: dict[str, str]) -> None:
    """Carries a command out; raises when it cannot be done here."""
    if sys.platform != "win32":
        raise OSError("Computer commands are only supported on Windows for now")
    if command.action in _KEYS:
        _press(_KEYS[command.action])
    elif command.action == "volume_set":
        # Each volume key moves 2%: go to 0, then up to the level asked for.
        _press(_KEYS["volume_down"], 50)
        _press(_KEYS["volume_up"], round(int(command.value or 0) / 2))
    elif command.action == "lock_screen":
        import ctypes

        if not ctypes.windll.user32.LockWorkStation():  # type: ignore[attr-defined]
            raise OSError("Could not lock the screen")
    elif command.action == "open_app":
        target = apps.get(str(command.value))
        if not target:
            raise OSError(f"{command.value} is not in the list of apps")
        os.startfile(target)  # type: ignore[attr-defined]  # only names the owner listed
    else:
        raise OSError(f"Unknown command {command.action}")
