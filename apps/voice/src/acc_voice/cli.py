"""acc-voice: the voice satellite's command line (run from the repository with `pnpm voice …`)."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import re
import sys

from . import config as cfg
from . import pc, voice_id
from .client import Replaced, Unauthorized, VoiceClient

USAGE = """\
acc-voice pair <server-url> <code> [--name <name>]   Pair with a code from Settings → Devices
acc-voice start                                       Listen for the wake word and answer
acc-voice status                                      Show the pairing and settings
acc-voice say <text> [--language nl|en|hr]           Test a voice
acc-voice set-voice <nl|en|hr> <piper-voice>          Choose a voice, e.g. en en_GB-alan-medium
acc-voice interrupt on|off [--level 0.02]             Interrupting it while it speaks
acc-voice learn-voice                                 Learn your voice (answer only you)
acc-voice forget-voice                                Answer every voice again
acc-voice microphones                                 List microphones
acc-voice test-mic [--seconds 30]                     Show how loud it hears you, what it hears
"""


def _pair(args: argparse.Namespace) -> int:
    try:
        config = cfg.pair(args.server_url, args.code, args.name)
    except cfg.PairingError as exc:
        print(exc, file=sys.stderr)
        return 1
    path = cfg.save(config)
    print(f'Paired as "{config.device_name}". Settings saved to {path}')
    print("Start listening with: pnpm voice start")
    return 0


def _status(_args: argparse.Namespace) -> int:
    config = cfg.load()
    print(f"Settings: {cfg.config_path()}")
    if not config.paired:
        print(
            "Not paired yet. Create a code in Settings → Devices, then:\n"
            "  pnpm voice pair <url> <code>"
        )
        return 1
    print(f'Paired as "{config.device_name}" with {config.server_url}')
    print(f"Wake word: {config.wake_word} · default language: {config.default_language}")
    print("Voices: " + ", ".join(f"{k}={v}" for k, v in sorted(config.voices.items())))
    print(f"Voice ID: {'on' if voice_id.active() else 'off (pnpm voice learn-voice)'}")
    print(f"Interrupting: {'on' if config.barge_in else 'off'} (level {config.barge_in_level})")
    return 0


#: A Piper voice name: language_REGION-name-quality, e.g. en_GB-alan-medium.
_VOICE_NAME = re.compile(r"^[a-z]{2,3}_[A-Z]{2}-[a-z0-9_]+-(x_low|low|medium|high)$")


def _set_voice(args: argparse.Namespace) -> int:
    if not _VOICE_NAME.match(args.voice):
        print(
            "That is not a Piper voice name (such as en_GB-alan-medium); see "
            "https://huggingface.co/rhasspy/piper-voices",
            file=sys.stderr,
        )
        return 1
    config = cfg.load()
    config.voices[args.language] = args.voice
    cfg.save(config)
    print(f"{args.language} now speaks with {args.voice}; it is downloaded the first time.")
    return 0


def _interrupt(args: argparse.Namespace) -> int:
    config = cfg.load()
    config.barge_in = args.state == "on"
    if args.level is not None:
        if not 0 < args.level < 1:
            print("The level is between 0 and 1, such as 0.02.", file=sys.stderr)
            return 1
        config.barge_in_level = args.level
    cfg.save(config)
    print(
        f"Interrupting is {args.state} (level {config.barge_in_level}). "
        "Restart the satellite to use it."
    )
    return 0


def _say(args: argparse.Namespace) -> int:
    from .audio import Mouth

    Mouth(cfg.load()).say(args.text, args.language)
    return 0


def _microphones(_args: argparse.Namespace) -> int:
    from .audio import microphones

    for name in microphones():
        print(name)
    return 0


def _test_mic(args: argparse.Namespace) -> int:
    import time

    from .audio import SR, Ears, Microphone, NoSound, Recognizer, Segmenter
    from .text import strip_wake_word

    config = cfg.load()
    print("Loading speech recognition…")
    recognizer = Recognizer(config.asr_model)
    device = Ears(config, lambda _burst: None)._device()
    segmenter = Segmenter(min_level=config.mic_level)
    loudest = peak = 0.0
    heard = 0
    last = time.monotonic()
    deadline = last + args.seconds
    try:
        with Microphone(device) as mic:
            print(f"Microphone: {mic.name} · speech threshold (mic_level): {config.mic_level}")
            print(f'Say for example "{config.wake_word}, hoe laat is het?". Ctrl+C stops.\n')
            while time.monotonic() < deadline:
                burst = segmenter.feed(mic.read())
                peak = max(peak, segmenter.level)
                loudest = max(loudest, segmenter.level)
                if time.monotonic() - last >= 0.25:
                    bar = "#" * min(40, int(peak / 0.001))
                    speech = peak > max(segmenter.noise * 3, config.mic_level)
                    mark = " speech" if speech else "       "
                    print(f"\r level {peak:.4f} |{bar:<40}|{mark}", end="", flush=True)
                    peak, last = 0.0, time.monotonic()
                if burst is not None:
                    heard += 1
                    text = recognizer.transcribe(burst)
                    request = strip_wake_word(text, config.wake_word)
                    print(f"\n heard ({len(burst) / SR:.1f} s): {text!r}")
                    print(
                        f"   wake word: yes, request {request!r}"
                        if request is not None
                        else "   wake word: no"
                    )
    except KeyboardInterrupt:
        pass
    except NoSound as exc:
        print(f"\n{exc}", file=sys.stderr)
        return 1
    print(f"\n\nLoudest: {loudest:.4f} · room noise: {segmenter.noise:.4f} · sentences: {heard}")
    if heard == 0:
        print(
            "No sentence was heard. If the level stayed low, set a lower mic_level, or another\n"
            f"microphone (see: pnpm voice microphones), in {cfg.config_path()}"
        )
    return 0


def _learn_voice(_args: argparse.Namespace) -> int:
    from .audio import record

    if not voice_id.ensure_model():
        print("The voice ID model could not be downloaded; try again when online.", file=sys.stderr)
        return 1
    clips = []
    for i, line in enumerate(voice_id.LINES, 1):
        input(f"\n{i}/{len(voice_id.LINES)} Press Enter, then read aloud:\n   {line}\n")
        clips.append(record(5.0))
        if voice_id.speech_seconds(clips[-1]) < voice_id.MIN_SECONDS:
            print("That was too quiet; check the microphone and run learn-voice again.")
            return 1
    voice_id.enroll(clips)
    print("\nLearned. The satellite now answers only your voice.")
    return 0


def _forget_voice(_args: argparse.Namespace) -> int:
    print("Forgotten." if voice_id.forget() else "There was no voiceprint.")
    return 0


def _start(_args: argparse.Namespace) -> int:
    config = cfg.load()
    if not config.paired or not config.server_url or not config.token:
        print("Not paired yet: pnpm voice pair <server-url> <code>", file=sys.stderr)
        return 1
    try:
        return asyncio.run(_listen(config))
    except KeyboardInterrupt:
        return 0


async def _listen(config: cfg.Config) -> int:
    from .assistant import Assistant
    from .audio import Ears, Mouth, Recognizer

    print("Loading speech recognition (the first time downloads about 670 MB)…")
    recognizer = await asyncio.to_thread(Recognizer, config.asr_model)
    mouth = Mouth(config)
    if voice_id.print_path().exists():
        await asyncio.to_thread(voice_id.ensure_model)
    else:
        print("Voice ID is off: every voice is answered. Turn it on with: pnpm voice learn-voice")

    client = VoiceClient(
        cfg.connect_url(config.server_url or ""),
        config.token or "",
        version=cfg.VERSION,
        platform=cfg.device_platform(),
        on_status=lambda s: print(f"[{s}]"),
        on_announce=lambda text, language: announce(text, language),
    )
    loop = asyncio.get_running_loop()
    announcements: set[asyncio.Task] = set()

    def announce(text: str, language: str) -> None:
        # The daily briefing (M64): said when the satellite is quiet.
        task = loop.create_task(assistant.announce(text, language))
        announcements.add(task)
        task.add_done_callback(announcements.discard)

    bursts: asyncio.Queue = asyncio.Queue(maxsize=4)

    def on_burst(burst) -> None:
        def put() -> None:
            with contextlib.suppress(asyncio.QueueFull):  # never fall behind the room
                bursts.put_nowait(burst)

        loop.call_soon_threadsafe(put)

    checks: set[asyncio.Task] = set()

    def on_interrupt(burst) -> None:
        # Heard while it speaks: checked at once, next to the request being answered.
        def check() -> None:
            task = loop.create_task(assistant.interrupt(burst))
            checks.add(task)
            task.add_done_callback(checks.discard)

        loop.call_soon_threadsafe(check)

    ears = Ears(config, on_burst, on_interrupt)
    assistant = Assistant(
        wake_word=config.wake_word,
        default_language=config.default_language,
        recognize=recognizer.transcribe,
        is_owner=lambda audio: voice_id.is_owner(audio, config.voice_id_threshold),
        ask=client.ask,
        speak=mouth.say,
        stop_speaking=mouth.stop,
        mute=ears.mute,
        on_text=lambda who, text: print(f"{who}: {text}"),
        parse_pc=lambda request: pc.parse(request, config.apps),
        run_pc=lambda command: pc.execute(command, config.apps),
        report_pc=client.report_action,
    )

    async def handle_bursts() -> None:
        while True:
            burst = await bursts.get()
            try:
                await assistant.handle(burst)
            except Exception:
                logging.getLogger("acc_voice").exception("Could not handle a request")

    connection = asyncio.create_task(client.run())
    worker = asyncio.create_task(handle_bursts())
    ears.start()
    print(f'Say "{config.wake_word}" and your question. Ctrl+C stops.')
    try:
        await connection
    except Unauthorized:
        print("This satellite was removed or paired again. Pair it again.", file=sys.stderr)
        return 1
    except Replaced:
        print("Another copy of this satellite connected; this one stopped.", file=sys.stderr)
        return 1
    finally:
        ears.stop()
        worker.cancel()
    return 0


def main(argv: list[str] | None = None) -> int:
    # Croatian letters (č, ć, đ) in a Windows console.
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    for noisy in ("httpx", "huggingface_hub", "websockets"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    parser = argparse.ArgumentParser(prog="acc-voice", usage=USAGE)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("pair")
    p.add_argument("server_url")
    p.add_argument("code")
    p.add_argument("--name")
    p.set_defaults(run=_pair)
    sub.add_parser("start").set_defaults(run=_start)
    sub.add_parser("status").set_defaults(run=_status)
    s = sub.add_parser("say")
    s.add_argument("text")
    s.add_argument("--language", default="nl", choices=["nl", "en", "hr"])
    s.set_defaults(run=_say)
    v = sub.add_parser("set-voice")
    v.add_argument("language", choices=["nl", "en", "hr"])
    v.add_argument("voice")
    v.set_defaults(run=_set_voice)
    i = sub.add_parser("interrupt")
    i.add_argument("state", choices=["on", "off"])
    i.add_argument("--level", type=float)
    i.set_defaults(run=_interrupt)
    sub.add_parser("learn-voice").set_defaults(run=_learn_voice)
    sub.add_parser("forget-voice").set_defaults(run=_forget_voice)
    sub.add_parser("microphones").set_defaults(run=_microphones)
    t = sub.add_parser("test-mic")
    t.add_argument("--seconds", type=float, default=30.0)
    t.set_defaults(run=_test_mic)
    args = parser.parse_args(argv)
    return int(args.run(args))


if __name__ == "__main__":
    raise SystemExit(main())
