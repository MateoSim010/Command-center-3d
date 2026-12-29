"""Computer commands: recognised from fixed phrases only, and carried out by the satellite."""

import asyncio

import numpy as np
import pytest

from acc_voice import pc
from acc_voice.assistant import Assistant
from acc_voice.client import Reply
from acc_voice.pc import DEFAULT_APPS, PcCommand, done_sentence, parse

APPS = {**DEFAULT_APPS, "spotify": "spotify:"}


@pytest.mark.parametrize(
    ("said", "expected"),
    [
        ("Zet het volume op 30", PcCommand("volume_set", 30)),
        ("volume 70 procent", PcCommand("volume_set", 70)),
        ("Set the volume to 25 percent.", PcCommand("volume_set", 25)),
        ("Postavi glasnoću na 40", PcCommand("volume_set", 40)),
        ("Volume op 250", PcCommand("volume_set", 100)),
        ("Harder", PcCommand("volume_up")),
        ("Zet het geluid zachter.", PcCommand("volume_down")),
        ("Turn it up", PcCommand("volume_up")),
        ("Tiše", PcCommand("volume_down")),
        ("Geluid uit", PcCommand("mute")),
        ("Pauze.", PcCommand("play_pause")),
        ("Play the music", PcCommand("play_pause")),
        ("Volgende nummer", PcCommand("next_track")),
        ("Sljedeća pjesma", PcCommand("next_track")),
        ("Vorige", PcCommand("previous_track")),
        ("Vergrendel het scherm", PcCommand("lock_screen")),
        ("Lock my computer", PcCommand("lock_screen")),
        ("Zaključaj računalo", PcCommand("lock_screen")),
        ("Open Spotify", PcCommand("open_app", "spotify")),
        ("Start de rekenmachine", PcCommand("open_app", "rekenmachine")),
        ("Otvori kalkulator", PcCommand("open_app", "kalkulator")),
    ],
)
def test_fixed_phrases_in_three_languages(said, expected):
    assert parse(said, APPS) == expected


@pytest.mark.parametrize(
    "said",
    [
        "Start de researcher op project Website",  # an agent: for the Command Center
        "Open het bestand met de cijfers",  # not an app the owner listed
        "Hoe hard staat het volume?",  # a question, not a command
        "Wat is de volgende stap in het plan?",
        "Draai de backup workflow",
    ],
)
def test_everything_else_goes_to_the_command_center(said):
    assert parse(said, APPS) is None


def test_what_jarvis_says_afterwards():
    assert done_sentence(PcCommand("volume_set", 30), "nl", True) == "Volume op 30 procent."
    assert done_sentence(PcCommand("open_app", "spotify"), "en", True) == "Opening spotify."
    assert done_sentence(PcCommand("play_pause"), "nl", True) == ""  # media keys: silence
    assert done_sentence(PcCommand("mute"), "hr", False) == "To nije uspjelo na ovom računalu."


def test_only_listed_apps_can_be_opened(monkeypatch):
    monkeypatch.setattr(pc.sys, "platform", "win32")
    with pytest.raises(OSError, match="not in the list"):
        pc.execute(PcCommand("open_app", "regedit"), APPS)


def test_the_assistant_carries_commands_out_itself_and_reports_them():
    ran, reported, spoken, asked = [], [], [], []

    async def report(action, ok, detail):
        reported.append((action, ok, detail))

    async def ask(text, language, on_delta):
        asked.append(text)
        return Reply("", None, None)

    def run(command):
        if command.action == "lock_screen":
            raise OSError("not allowed here")
        ran.append(command)

    heard = ["Jarvis, zet het volume op 30", "Jarvis, vergrendel het scherm"]
    assistant = Assistant(
        wake_word="Jarvis",
        default_language="nl",
        recognize=lambda _audio: heard.pop(0),
        is_owner=lambda _audio: True,
        ask=ask,
        speak=lambda text, lang: spoken.append((text, lang)),
        stop_speaking=lambda: None,
        parse_pc=lambda request: parse(request, APPS),
        run_pc=run,
        report_pc=report,
    )

    async def go():
        burst = np.zeros(16000, dtype=np.float32)
        await assistant.handle(burst)
        assistant.listening_until = 0
        await assistant.handle(burst)

    asyncio.run(go())
    assert ran == [PcCommand("volume_set", 30)]
    assert reported == [("volume_set", True, "30"), ("lock_screen", False, None)]
    assert spoken == [
        ("Volume op 30 procent.", "nl"),
        ("Dat lukte niet op deze computer.", "nl"),
    ]
    assert asked == []  # nothing was sent to the Command Center
