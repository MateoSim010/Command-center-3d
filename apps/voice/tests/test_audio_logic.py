"""Audio logic that needs no microphone or model: cutting speech into bursts, voice ID maths."""

import numpy as np

from acc_voice import voice_id
from acc_voice.audio import BLOCK, SR, Segmenter


def blocks(level: float, seconds: float, rng: np.random.Generator) -> list[np.ndarray]:
    n = round(seconds * SR / BLOCK)
    return [(rng.standard_normal(BLOCK) * level).astype(np.float32) for _ in range(n)]


def test_cuts_speech_between_silences_with_a_little_audio_before_it():
    rng = np.random.default_rng(1)
    seg = Segmenter()
    stream = blocks(0.002, 1.0, rng) + blocks(0.1, 1.2, rng) + blocks(0.002, 1.0, rng)
    bursts = [b for block in stream if (b := seg.feed(block)) is not None]
    assert len(bursts) == 1
    # Speech (1.2 s) plus pre-roll (0.4 s) plus the silence that ended it (0.7 s), roughly.
    assert 2.0 <= len(bursts[0]) / SR <= 2.6


def test_ignores_clicks_too_short_to_be_speech():
    rng = np.random.default_rng(2)
    seg = Segmenter()
    stream = blocks(0.002, 1.0, rng) + blocks(0.1, 0.08, rng) + blocks(0.002, 1.0, rng)
    assert all(seg.feed(block) is None for block in stream)


def test_follows_a_noisy_room():
    rng = np.random.default_rng(3)
    seg = Segmenter()
    # A steady fan is not speech, even though it is above the minimum level.
    assert all(seg.feed(b) is None for b in blocks(0.004, 3.0, rng))
    assert seg.noise > 0.003


def test_voice_id_features_and_speech_length():
    rng = np.random.default_rng(4)
    clip = (rng.standard_normal(SR) * 0.1).astype(np.float32)
    feats = voice_id.fbank(clip)
    assert feats.shape == (98, 80)
    assert abs(float(feats.mean())) < 1e-3
    assert voice_id.speech_seconds(clip) > 0.9
    assert voice_id.speech_seconds(np.zeros(SR, dtype=np.float32)) == 0.0


def test_without_a_voiceprint_everyone_is_heard(tmp_path, monkeypatch):
    monkeypatch.setenv("ACC_VOICE_HOME", str(tmp_path))
    voice_id._owner.cache_clear()
    assert not voice_id.active()
    assert voice_id.is_owner(np.zeros(SR, dtype=np.float32), 0.3)


def test_listening_while_speaking_needs_loud_speech_and_ends_in_seconds():
    from acc_voice.audio import interrupt_segmenter
    from acc_voice.config import Config

    seg = interrupt_segmenter(Config())
    rng = np.random.default_rng(1)
    # The reply heard softly from the speakers does not count.
    soft = [(rng.standard_normal(BLOCK) * 0.01).astype(np.float32) for _ in range(200)]
    assert all(seg.feed(b) is None for b in soft)
    # The owner talking loudly over it gives a burst within a few seconds, even without a pause.
    loud = (rng.standard_normal(BLOCK) * 0.1).astype(np.float32)
    bursts = [seg.feed(loud) for _ in range(int(4 * SR / BLOCK))]
    found = [b for b in bursts if b is not None]
    assert found and len(found[0]) <= 3.5 * SR
