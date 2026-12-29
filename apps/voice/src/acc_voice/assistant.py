"""What happens with one burst of speech: recognise, check the voice, find the wake word, ask the
Command Center and speak the reply sentence by sentence while it is still being written. While it
speaks, the owner can interrupt it (M50): the wake word or "stop" cuts it short, and a request
said with the wake word is answered next."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable

import numpy as np

from .client import Reply, ReplyError
from .pc import PcCommand, done_sentence
from .text import SentenceBuffer, guess_language, is_stop, strip_wake_word

log = logging.getLogger("acc_voice.assistant")

#: Said when only the wake word was heard: the next sentence is the request.
ACKNOWLEDGE = {"nl": "Ja?", "en": "Yes?", "hr": "Da?"}
#: Said when the Command Center could not answer.
FAILED = {
    "nl": "Dat lukte niet: {reason}",
    "en": "That did not work: {reason}",
    "hr": "To nije uspjelo: {reason}",
}

Ask = Callable[..., Awaitable[Reply]]


class Assistant:
    def __init__(
        self,
        *,
        wake_word: str,
        default_language: str,
        recognize: Callable[[np.ndarray], str],
        is_owner: Callable[[np.ndarray], bool],
        ask: Ask,
        speak: Callable[[str, str], None],
        stop_speaking: Callable[[], None],
        mute: Callable[[bool], None] = lambda _m: None,
        clock: Callable[[], float] = time.monotonic,
        follow_up_seconds: float = 8.0,
        on_text: Callable[[str, str], None] = lambda _who, _text: None,
        parse_pc: Callable[[str], PcCommand | None] = lambda _request: None,
        run_pc: Callable[[PcCommand], None] = lambda _command: None,
        report_pc: Callable[[str, bool, str | None], Awaitable[None]] | None = None,
    ) -> None:
        self.wake_word = wake_word
        self.default_language = default_language
        self._recognize = recognize
        self._is_owner = is_owner
        self._ask = ask
        self._speak = speak
        self._stop_speaking = stop_speaking
        self._mute = mute
        self._clock = clock
        self._follow_up = follow_up_seconds
        self._on_text = on_text
        self._parse_pc = parse_pc
        self._run_pc = run_pc
        self._report_pc = report_pc
        #: Until when a request is accepted without the wake word (right after one was heard,
        #: or right after a reply, so a conversation can go on naturally).
        self.listening_until = 0.0
        #: Set while the owner interrupted: the sentences still queued are not spoken.
        self._cut = False
        #: A request said while interrupting, answered as soon as the current one is done.
        self._next: str | None = None
        self.speaking = False
        self._hearing = asyncio.Lock()

    async def say(self, text: str, language: str) -> None:
        """
        Speaks with the microphone muted for requests, so the satellite never answers itself;
        only an interruption is listened for meanwhile (see interrupt).
        """
        if self._cut:
            return
        self._mute(True)
        self.speaking = True
        try:
            await asyncio.to_thread(self._speak, text, language)
        finally:
            self.speaking = False
            self._mute(False)

    async def announce(self, text: str, language: str, wait_seconds: float = 60.0) -> bool:
        """
        Says something the Command Center sends on its own (the daily briefing), once the
        satellite is quiet: never over its own reply or while it listens to a request. Gives up
        when it stays busy, so an old announcement is not said much later.
        """
        waited = 0.0
        while self.speaking or self._hearing.locked():
            if waited >= wait_seconds:
                return False
            await asyncio.sleep(0.25)
            waited += 0.25
        self._on_text("assistant", text)
        await self.say(text, language)
        return True

    async def _hear(self, burst: np.ndarray) -> str | None:
        """The owner's words in a burst, or None (nothing said, or someone else)."""
        async with self._hearing:
            text = await asyncio.to_thread(self._recognize, burst)
            if not text:
                return None
            if not await asyncio.to_thread(self._is_owner, burst):
                log.info("Ignored a voice that is not the owner's")
                return None
        return text

    async def interrupt(self, burst: np.ndarray) -> bool:
        """
        Speech heard while the satellite talks. Only the owner's voice with the wake word, or a
        plain "stop", cuts it short: its own voice from the speakers is neither. Returns whether
        it stopped.
        """
        if not self.speaking:
            return False
        text = await self._hear(burst)
        if text is None:
            return False
        request = strip_wake_word(text, self.wake_word)
        if request is None and not is_stop(text):
            return False
        self._cut = True
        self._stop_speaking()
        if request and not is_stop(request):
            self._next = request
            self._on_text("you", request)
        elif request == "":
            # Only the wake word: the owner is about to say something; listen without it.
            self.listening_until = self._clock() + self._follow_up
        log.info("Interrupted")
        return True

    async def handle(self, burst: np.ndarray) -> None:
        text = await self._hear(burst)
        if text is None:
            return
        self._cut = False
        await self._handle_text(text)
        # A request said while interrupting the reply comes next, without the wake word.
        while self._next is not None:
            request, self._next = self._next, None
            await self._respond(request)

    async def _handle_text(self, text: str) -> None:
        request = strip_wake_word(text, self.wake_word)
        if request is None:
            if self._clock() > self.listening_until:
                return  # talk in the room, not meant for the satellite
            request = text
        self.listening_until = 0.0
        if request == "":
            self.listening_until = self._clock() + self._follow_up
            await self.say(ACKNOWLEDGE.get(self.default_language, "?"), self.default_language)
            return
        if is_stop(request):
            self._stop_speaking()
            return
        self._on_text("you", request)
        await self._respond(request)

    async def _respond(self, request: str) -> None:
        self._cut = False
        language = guess_language(request, self.default_language)
        command = self._parse_pc(request)
        if command is not None:
            await self._computer(command, language)
            return
        await self._answer(request, language)
        self.listening_until = self._clock() + self._follow_up

    async def _computer(self, command: PcCommand, language: str) -> None:
        """A computer command: carried out here at once (low risk), then reported for the audit."""
        try:
            await asyncio.to_thread(self._run_pc, command)
            ok = True
        except Exception as exc:
            log.warning("Computer command %s failed: %s", command.action, exc)
            ok = False
        if self._report_pc is not None:
            detail = None if command.value is None else str(command.value)
            try:
                await self._report_pc(command.action, ok, detail)
            except Exception:
                log.warning("Could not report the computer command", exc_info=True)
        sentence = done_sentence(command, language, ok)
        self._on_text("assistant", sentence or f"[{command.action}]")
        if sentence:
            await self.say(sentence, language)

    async def _answer(self, request: str, language: str) -> None:
        sentences: asyncio.Queue[str | None] = asyncio.Queue()
        buffer = SentenceBuffer()

        async def speaker() -> None:
            while (sentence := await sentences.get()) is not None:
                await self.say(sentence, language)

        speaking = asyncio.create_task(speaker())

        def on_delta(delta: str) -> None:
            for sentence in buffer.feed(delta):
                sentences.put_nowait(sentence)

        try:
            reply = await self._ask(request, language, on_delta)
            for sentence in buffer.flush():
                sentences.put_nowait(sentence)
            self._on_text("assistant", reply.text)
        except ReplyError as error:
            log.warning("No reply (%s): %s", error.code, error.message)
            buffer.flush()
            template = FAILED.get(language, FAILED["en"])
            sentences.put_nowait(template.format(reason=error.message))
            self._on_text("assistant", f"[{error.code}] {error.message}")
        finally:
            sentences.put_nowait(None)
            await speaking
