"""Microphone, speech recognition and speech output. Everything here stays on this computer.

Heavy libraries (sounddevice, onnx-asr, Piper) are imported only when used, so the protocol
and text logic can be tested without them.
"""

from __future__ import annotations

import collections
import logging
import os
import threading
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .config import Config, home
from .text import speakable, to_cyrillic

log = logging.getLogger("acc_voice.audio")

SR = 16000
#: 80 ms per microphone block.
BLOCK = 1280


class Segmenter:
    """
    Cuts a stream of microphone blocks into bursts of speech, by loudness against a noise floor
    that follows the room. A burst keeps a little audio from before it started, because the soft
    start of a word ("Jar-") is quieter than the rest.
    """

    def __init__(
        self,
        *,
        pre_roll: float = 0.4,
        end_silence: float = 0.7,
        min_speech: float = 0.3,
        max_length: float = 30.0,
        min_level: float = 0.004,
    ) -> None:
        blocks = lambda seconds: max(1, round(seconds * SR / BLOCK))  # noqa: E731
        self._pre = collections.deque(maxlen=blocks(pre_roll))
        self._end_blocks = blocks(end_silence)
        self._min_blocks = blocks(min_speech)
        self._max_blocks = blocks(max_length)
        self._min_level = min_level
        self.noise = min_level / 3
        #: Loudness of the last block (for the microphone test).
        self.level = 0.0
        self._burst: list[np.ndarray] = []
        self._loud = 0
        self._quiet = 0

    def feed(self, block: np.ndarray) -> np.ndarray | None:
        """Takes one block (float32, 16 kHz); returns a finished burst when one just ended."""
        level = float(np.sqrt(np.mean(block.astype(np.float64) ** 2)))
        self.level = level
        loud = level > max(self.noise * 3, self._min_level)
        if not self._burst:
            if loud:
                self._burst = [*self._pre, block]
                self._loud, self._quiet = 1, 0
            else:
                # Follow the room's noise slowly while nobody is talking.
                self.noise = 0.95 * self.noise + 0.05 * level
                self._pre.append(block)
            return None
        self._burst.append(block)
        if loud:
            self._loud += 1
            self._quiet = 0
        else:
            self._quiet += 1
        if self._quiet >= self._end_blocks or len(self._burst) >= self._max_blocks:
            burst, loud_blocks = self._burst, self._loud
            self._burst, self._loud, self._quiet = [], 0, 0
            self._pre.clear()
            if loud_blocks >= self._min_blocks:
                return np.concatenate(burst).astype(np.float32)
        return None


def interrupt_segmenter(config: Config) -> Segmenter:
    """
    Listens while the satellite speaks (M50): only speech louder than the reply coming from the
    speakers counts, and bursts end after a few seconds even if the reply goes on.
    """
    return Segmenter(min_level=config.barge_in_level, max_length=3.0, end_silence=0.5)


class Ears:
    """
    Listens on the microphone in a background thread and hands over bursts of speech. While
    muted (the satellite speaks) it only listens for an interruption, if that is on.
    """

    def __init__(
        self,
        config: Config,
        on_burst: Callable[[np.ndarray], None],
        on_interrupt: Callable[[np.ndarray], None] | None = None,
    ) -> None:
        self._config = config
        self._on_burst = on_burst
        self._on_interrupt = on_interrupt
        self._muted = threading.Event()
        self._stopped = threading.Event()
        self._thread: threading.Thread | None = None

    def mute(self, muted: bool) -> None:
        """While the satellite speaks it takes no requests, so it never answers itself."""
        if muted:
            self._muted.set()
        else:
            self._muted.clear()

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="ears", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stopped.set()

    def _device(self):
        import sounddevice as sd

        wanted = (self._config.microphone or "").lower()
        if not wanted:
            return None
        for index, dev in enumerate(sd.query_devices()):
            if dev["max_input_channels"] > 0 and wanted in dev["name"].lower():
                return index
        log.warning("Microphone %r not found; using the default", self._config.microphone)
        return None

    def _run(self) -> None:
        segmenter = Segmenter(min_level=self._config.mic_level)
        listen_in = self._config.barge_in and self._on_interrupt is not None
        interrupting = interrupt_segmenter(self._config)
        while not self._stopped.is_set():
            try:
                with Microphone(self._device()) as mic:
                    log.info("Listening on %s", mic.name)
                    while not self._stopped.is_set():
                        block = mic.read()
                        if self._muted.is_set():
                            segmenter = Segmenter(min_level=self._config.mic_level)
                            if listen_in:
                                cut = interrupting.feed(block)
                                if cut is not None and self._on_interrupt is not None:
                                    self._on_interrupt(cut)
                            continue
                        interrupting = interrupt_segmenter(self._config)
                        burst = segmenter.feed(block)
                        if burst is not None:
                            self._on_burst(burst)
            except NoSound as exc:
                log.warning("%s Trying again in 5 seconds.", exc)
                self._stopped.wait(5)
            except Exception:
                log.warning("Microphone error; trying again in 5 seconds", exc_info=True)
                self._stopped.wait(5)


class NoSound(Exception):
    """The microphone opened but delivers nothing."""


class Microphone:
    """
    A microphone stream that notices when no sound arrives. Some devices (a Bluetooth headset
    in music mode, a microphone another app holds, one blocked by Windows privacy settings)
    open fine and then deliver nothing; a plain blocking read would wait forever.
    """

    def __init__(self, device: int | None, timeout: float = 3.0) -> None:
        import queue

        import sounddevice as sd

        self._timeout = timeout
        self._blocks: queue.Queue[np.ndarray] = queue.Queue(maxsize=200)
        index = device if device is not None else sd.default.device[0]
        self.name = str(sd.query_devices(index)["name"])

        def callback(indata, _frames, _time, _status) -> None:
            if not self._blocks.full():
                self._blocks.put_nowait(indata[:, 0].copy())

        self._stream = sd.InputStream(
            samplerate=SR,
            channels=1,
            dtype="float32",
            blocksize=BLOCK,
            device=device,
            callback=callback,
        )

    def __enter__(self) -> Microphone:
        self._stream.start()
        return self

    def __exit__(self, *_exc) -> None:
        self._stream.close()

    def read(self) -> np.ndarray:
        import queue

        try:
            return self._blocks.get(timeout=self._timeout)
        except queue.Empty:
            raise NoSound(
                f'No sound from "{self.name}". Is it a Bluetooth headset (choose its hands-free '
                "microphone or another one), in use by another app, muted, or blocked in Windows "
                "Settings → Privacy → Microphone? Pick one with: pnpm voice microphones."
            ) from None


class Recognizer:
    """Speech to text with Parakeet v3 (NL, EN, HR and 22 more), on the CPU."""

    def __init__(self, model: str) -> None:
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        import onnx_asr

        self._asr = onnx_asr.load_model(model, quantization="int8")

    def transcribe(self, audio: np.ndarray) -> str:
        return str(self._asr.recognize(louder(audio), sample_rate=SR)).strip()


def louder(audio: np.ndarray, target: float = 0.5) -> np.ndarray:
    """Brings a quiet recording (e.g. a Bluetooth headset) up to a level recognition likes."""
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    if peak <= 0 or peak >= target:
        return audio
    return (audio * min(target / peak, 30.0)).astype(np.float32)


def voices_folder() -> Path:
    return home() / "voices"


class Mouth:
    """Speaks replies with a Piper voice per language; voices are downloaded on first use."""

    def __init__(self, config: Config) -> None:
        self._config = config
        self._voices: dict[str, object] = {}
        self._lock = threading.Lock()

    def _voice(self, language: str):
        from piper_tts import PiperVoice
        from piper_tts.download_voices import download_voice

        name = self._config.voices.get(language) or self._config.voices.get(
            self._config.default_language
        )
        if name is None:
            raise LookupError(f"No voice set for language {language!r}")
        if name not in self._voices:
            folder = voices_folder()
            model = folder / f"{name}.onnx"
            if not model.exists():
                log.info("Downloading the %s voice %s", language, name)
                folder.mkdir(parents=True, exist_ok=True)
                name = download_voice(name, folder)
                model = folder / f"{name}.onnx"
            self._voices[name] = PiperVoice.load(model)
        return name, self._voices[name]

    def say(self, text: str, language: str) -> None:
        """Speaks and returns when done (or when stop() was called)."""
        import sounddevice as sd

        clean = speakable(text)
        if not clean:
            return
        with self._lock:
            name, voice = self._voice(language)
            # The Serbian voice reads Croatian far better in Cyrillic.
            if name.startswith("sr_"):
                clean = to_cyrillic(clean)
            chunks = list(voice.synthesize(clean))  # type: ignore[attr-defined]
            if not chunks:
                return
            audio = np.concatenate([c.audio_float_array for c in chunks])
            sd.play(audio, chunks[0].sample_rate)
            sd.wait()

    def stop(self) -> None:
        import sounddevice as sd

        sd.stop()


def record(seconds: float) -> np.ndarray:
    """Records a clip from the default microphone (for learning the owner's voice)."""
    import sounddevice as sd

    clip = sd.rec(int(seconds * SR), samplerate=SR, channels=1, dtype="float32")
    sd.wait()
    return clip[:, 0]


def microphones() -> list[str]:
    import sounddevice as sd

    return [d["name"] for d in sd.query_devices() if d["max_input_channels"] > 0]
