"""The assistant with fake ears, voice and server: what is said, asked and spoken."""

import asyncio

import numpy as np

from acc_voice.assistant import Assistant
from acc_voice.client import Reply, ReplyError

BURST = np.zeros(16000, dtype=np.float32)


class Harness:
    def __init__(self, heard: list[str], *, owner=True, reply="Het is tien uur. Fijne dag!"):
        self.heard = list(heard)
        self.asked: list[tuple[str, str]] = []
        self.spoken: list[tuple[str, str]] = []
        self.muted: list[bool] = []
        self.stopped = 0
        self.now = 100.0
        self.reply = reply

        async def ask(text, language, on_delta):
            self.asked.append((text, language))
            if isinstance(self.reply, ReplyError):
                raise self.reply
            for word in self.reply.split(" "):
                on_delta(word + " ")
            return Reply(self.reply, "m", "c1")

        def stop():
            self.stopped += 1

        self.assistant = Assistant(
            wake_word="Jarvis",
            default_language="nl",
            recognize=lambda _audio: self.heard.pop(0),
            is_owner=lambda _audio: owner,
            ask=ask,
            speak=lambda text, lang: self.spoken.append((text, lang)),
            stop_speaking=stop,
            mute=self.muted.append,
            clock=lambda: self.now,
        )

    def hear(self, times: int = 1) -> None:
        async def go():
            self.loop = asyncio.get_running_loop()
            for _ in range(times):
                await self.assistant.handle(BURST)

        asyncio.run(go())


def test_answers_a_request_after_the_wake_word_sentence_by_sentence():
    h = Harness(["Jarvis, hoe laat is het?"])
    h.hear()
    assert h.asked == [("hoe laat is het?", "nl")]
    assert h.spoken == [("Het is tien uur.", "nl"), ("Fijne dag!", "nl")]
    # The microphone is off while speaking, on again afterwards.
    assert h.muted == [True, False, True, False]


def test_ignores_talk_without_the_wake_word_and_other_voices():
    h = Harness(["Wat eten we vanavond?"])
    h.hear()
    assert h.asked == []
    other = Harness(["Jarvis, hoe laat is het?"], owner=False)
    other.hear()
    assert other.asked == []


def test_wake_word_alone_then_the_request():
    h = Harness(["Jarvis.", "Wat is het weer morgen?"])
    h.hear()
    assert h.spoken == [("Ja?", "nl")]
    h.now += 3
    h.hear()
    assert h.asked == [("Wat is het weer morgen?", "nl")]


def test_a_follow_up_needs_no_wake_word_for_a_few_seconds():
    h = Harness(["Jarvis, what time is it?", "And tomorrow?", "Nice weather today"])
    h.reply = "It is ten."
    h.hear()
    h.now += 5
    h.hear()
    assert h.asked == [("what time is it?", "en"), ("And tomorrow?", "en")]
    h.now += 20
    h.hear()
    assert len(h.asked) == 2


def test_replies_in_the_language_of_the_request():
    h = Harness(["Jarvis, koliko je sati u Zagrebu?"], reply="Sada je deset sati.")
    h.hear()
    assert h.asked == [("koliko je sati u Zagrebu?", "hr")]
    assert h.spoken == [("Sada je deset sati.", "hr")]


def test_says_why_when_the_command_center_cannot_answer():
    h = Harness(["Jarvis, vertel een grap"], reply=ReplyError("offline", "geen verbinding"))
    h.hear()
    assert h.spoken == [("Dat lukte niet: geen verbinding", "nl")]


def test_stop_ends_speaking_without_asking():
    h = Harness(["Jarvis, stop."])
    h.hear()
    assert h.stopped == 1 and h.asked == []


class Interrupting(Harness):
    """A reply of three sentences; while the first is spoken, the owner says `cut`."""

    def __init__(self, cut: str, *, owner=True, then=None):
        super().__init__(["Jarvis, vertel iets.", cut, *(then or [])], owner=True)
        self.reply = "Eerste zin. Tweede zin. Derde zin."
        self.cut_owner = owner
        self.interrupted: list[bool] = []
        speak_one = self.assistant._speak

        def speak(text, lang):
            speak_one(text, lang)
            if len(self.spoken) == 1:
                # The owner talks over the first sentence (speaking runs in a worker thread,
                # as with a real voice; the interruption is checked on the event loop).
                async def over():
                    self.assistant._is_owner = lambda _a: self.cut_owner
                    self.interrupted.append(await self.assistant.interrupt(BURST))
                    self.assistant._is_owner = lambda _a: True

                asyncio.run_coroutine_threadsafe(over(), self.loop).result(timeout=5)

        self.assistant._speak = speak


def test_the_wake_word_or_stop_cuts_a_reply_short():
    for cut in ["Jarvis, stop.", "Stop!", "Jarvis."]:
        h = Interrupting(cut)
        h.hear()
        assert h.interrupted == [True], cut
        assert h.stopped == 1
        assert [text for text, _ in h.spoken] == ["Eerste zin."], cut


def test_a_request_said_while_interrupting_is_answered_next():
    h = Interrupting("Jarvis, hoe laat is het?")
    h.hear()
    assert h.interrupted == [True]
    assert [text for text, _ in h.asked] == ["vertel iets.", "hoe laat is het?"]
    # The rest of the first reply is dropped; the second is spoken in full.
    assert [text for text, _ in h.spoken] == [
        "Eerste zin.",
        "Eerste zin.",
        "Tweede zin.",
        "Derde zin.",
    ]


def test_other_talk_and_other_voices_do_not_interrupt():
    for cut, owner in [("Wat een mooi verhaal", True), ("Jarvis, stop.", False)]:
        h = Interrupting(cut, owner=owner)
        h.hear()
        assert h.interrupted == [False]
        assert h.stopped == 0
        assert len(h.spoken) == 3


def test_nothing_to_interrupt_when_silent():
    h = Harness(["Jarvis, stop."])

    async def go():
        return await h.assistant.interrupt(BURST)

    assert asyncio.run(go()) is False
    assert h.stopped == 0


def test_an_announcement_is_said_when_it_is_quiet():
    h = Harness([])

    async def go():
        assert await h.assistant.announce("Je dagelijkse briefing.", "nl")
        # Busy speaking for longer than it waits: given up, nothing said over it.
        h.assistant.speaking = True
        assert not await h.assistant.announce("Later.", "nl", wait_seconds=0.5)

    asyncio.run(go())
    assert h.spoken == [("Je dagelijkse briefing.", "nl")]
    assert h.muted == [True, False]
