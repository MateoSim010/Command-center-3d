"""Text helpers without audio: the wake word, the language of a request, what to say aloud."""

from __future__ import annotations

import re
import unicodedata

_WORD = re.compile(r"[\w']+", re.UNICODE)


def _fold(word: str) -> str:
    """Lower case without accents: "Džarvis" and "jarvis" compare alike."""
    decomposed = unicodedata.normalize("NFKD", word.lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def _distance(a: str, b: str) -> int:
    """Levenshtein distance (short words only)."""
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _sound(word: str) -> str:
    """Folds spellings that sound alike: "Džarvis" (Croatian) and "Jarvis"."""
    return re.sub(r"^d[zž]", "j", _fold(word))


def _sounds_like(word: str, wake: str) -> bool:
    w, k = _sound(word), _sound(wake)
    if w == k:
        return True
    # Recognition often bends a name a little ("Jervis", "Jarvi", "Jawisz"): allow one edit,
    # two for longer names, but never on short words that happen to be close.
    allowed = 1 if len(k) <= 6 else 2
    return len(w) >= len(k) - 1 and _distance(w, k) <= allowed


def strip_wake_word(text: str, wake: str, *, within: int = 3) -> str | None:
    """
    The request after the wake word, or None when the wake word was not said near the start.
    "Jarvis, hoe laat is het?" → "hoe laat is het?"; "Jarvis." → "" (listening for the request).
    """
    for index, match in enumerate(_WORD.finditer(text)):
        if index >= within:
            return None
        if _sounds_like(match.group(), wake):
            return text[match.end() :].lstrip(" ,.!?:;-—").strip()
    return None


# A handful of frequent words per language is enough to tell three languages apart.
_STOPWORDS = {
    "nl": {
        "de",
        "het",
        "een",
        "is",
        "en",
        "van",
        "ik",
        "je",
        "wat",
        "hoe",
        "laat",
        "niet",
        "op",
        "dat",
        "met",
        "voor",
        "zijn",
        "er",
        "maar",
        "morgen",
        "vandaag",
        "kun",
        "kan",
        "mijn",
        "waar",
        "wanneer",
        "waarom",
        "wie",
        "welke",
        "graag",
        "alsjeblieft",
        "zet",
        "doe",
    },
    "en": {
        "the",
        "a",
        "is",
        "and",
        "of",
        "i",
        "you",
        "what",
        "how",
        "it",
        "not",
        "on",
        "that",
        "with",
        "for",
        "are",
        "can",
        "my",
        "where",
        "when",
        "why",
        "who",
        "which",
        "please",
        "today",
        "tomorrow",
        "time",
        "weather",
        "set",
        "tell",
        "me",
    },
    "hr": {
        "je",
        "i",
        "u",
        "na",
        "da",
        "se",
        "što",
        "sto",
        "kako",
        "koliko",
        "sati",
        "nije",
        "mi",
        "ti",
        "to",
        "za",
        "sa",
        "s",
        "ja",
        "li",
        "gdje",
        "kada",
        "zašto",
        "tko",
        "koji",
        "molim",
        "danas",
        "sutra",
        "vrijeme",
        "reci",
        "možeš",
        "mozes",
    },
}


def guess_language(text: str, default: str) -> str:
    """The language of a request (nl, en or hr), by its common words; `default` when unclear."""
    words = [_fold(w) for w in _WORD.findall(text)]
    folded = {lang: {_fold(w) for w in ws} for lang, ws in _STOPWORDS.items()}
    scores = {lang: sum(w in ws for w in words) for lang, ws in folded.items()}
    # Letters only Croatian uses settle it.
    if re.search(r"[čćđšž]", text.lower()):
        scores["hr"] += 2
    best = max(scores, key=lambda lang: scores[lang])
    ranked = sorted(scores.values(), reverse=True)
    if ranked[0] == 0 or ranked[0] == ranked[1]:
        return default
    return best


def speakable(markdown: str) -> str:
    """Reply text as it should sound: no code, markup or long links (as in the web app)."""
    text = re.sub(r"```[\s\S]*?```", " ", markdown)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s+", "", text, flags=re.M)
    text = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", text, flags=re.M)
    text = re.sub(r"^\s*>\s?", "", text, flags=re.M)
    text = re.sub(r"(\*\*|__|\*|_|~~)(\S(?:.*?\S)?)\1", r"\2", text)
    text = text.replace("|", " ")
    text = re.sub(r"[ \t]+", " ", text)
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


_SENTENCE_END = re.compile(r"(?<=[.!?…])\s+")


class SentenceBuffer:
    """Collects a streamed reply and hands out whole sentences, so speaking can start early."""

    def __init__(self) -> None:
        self._pending = ""

    def feed(self, delta: str) -> list[str]:
        self._pending += delta
        parts = _SENTENCE_END.split(self._pending)
        self._pending = parts.pop()
        return [p.strip() for p in parts if p.strip()]

    def flush(self) -> list[str]:
        rest, self._pending = self._pending.strip(), ""
        return [rest] if rest else []


_LATIN_DIGRAPHS = {"lj": "љ", "nj": "њ", "dž": "џ"}
_LATIN_LETTERS = dict(
    zip("abvgdđežzijklmnoprstćufhcčš", "абвгдђежзијклмнопрстћуфхцчш", strict=True)
)


def to_cyrillic(text: str) -> str:
    """
    Croatian/Serbian Latin to Serbian Cyrillic, letter for letter. The Serbian Piper voice reads
    Cyrillic far better than Latin (tested 2026-12-19).
    """
    out: list[str] = []
    i = 0
    while i < len(text):
        pair = text[i : i + 2]
        if pair.lower() in _LATIN_DIGRAPHS:
            letter = _LATIN_DIGRAPHS[pair.lower()]
            out.append(letter.upper() if pair[0].isupper() else letter)
            i += 2
            continue
        ch = text[i]
        letter = _LATIN_LETTERS.get(ch.lower())
        out.append(ch if letter is None else letter.upper() if ch.isupper() else letter)
        i += 1
    return "".join(out)


_STOP = {
    "stop",
    "stoppen",
    "hou op",
    "ophouden",
    "zwijg",
    "stani",
    "prekini",
    "dosta",
    "never mind",
}


def is_stop(request: str) -> bool:
    """A request that only means "stop talking"."""
    return _fold(request).strip(" .!?,") in {_fold(s) for s in _STOP}
