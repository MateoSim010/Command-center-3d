from acc_voice.text import (
    SentenceBuffer,
    guess_language,
    is_stop,
    speakable,
    strip_wake_word,
    to_cyrillic,
)


def test_wake_word_at_the_start_returns_the_request():
    assert strip_wake_word("Jarvis, hoe laat is het?", "Jarvis") == "hoe laat is het?"
    assert strip_wake_word("Hey Jarvis what's the weather", "Jarvis") == "what's the weather"
    assert strip_wake_word("jarvis.", "Jarvis") == ""


def test_wake_word_tolerates_how_recognition_bends_the_name():
    assert strip_wake_word("Jervis, zet een timer", "Jarvis") == "zet een timer"
    assert strip_wake_word("Džarvis koliko je sati", "Jarvis") == "koliko je sati"
    assert strip_wake_word("Jarvi wat is dat", "Jarvis") == "wat is dat"


def test_no_wake_word_means_not_for_the_satellite():
    assert strip_wake_word("Wat eten we vanavond?", "Jarvis") is None
    # Only near the start: a name later in a sentence is talk about it, not to it.
    assert strip_wake_word("Ik vond die film met Jarvis erin leuk", "Jarvis") is None
    # Short words that happen to be close do not count.
    assert strip_wake_word("Jas aan, we gaan", "Jarvis") is None


def test_language_is_guessed_from_common_words():
    assert guess_language("hoe laat is het morgen in Amsterdam", "en") == "nl"
    assert guess_language("what is the weather like today", "nl") == "en"
    assert guess_language("koliko je sati u Zagrebu", "nl") == "hr"
    assert guess_language("Sutra će biti sunčano", "nl") == "hr"
    # Too short to tell: the default.
    assert guess_language("Amsterdam", "nl") == "nl"


def test_speakable_drops_markup_code_and_links():
    text = "## Plan\n- **Eerst** dit\n- Dan [de site](https://x.nl)\n```py\nprint(1)\n```\nKlaar."
    assert speakable(text) == "Plan\nEerst dit\nDan de site\nKlaar."


def test_sentences_are_handed_out_as_soon_as_they_are_complete():
    buffer = SentenceBuffer()
    assert buffer.feed("Het is tien") == []
    assert buffer.feed(" uur. Morgen wordt het") == ["Het is tien uur."]
    assert buffer.feed(" zonnig! En") == ["Morgen wordt het zonnig!"]
    assert buffer.flush() == ["En"]
    assert buffer.flush() == []


def test_croatian_latin_becomes_serbian_cyrillic_letter_for_letter():
    assert to_cyrillic("Sutra će u Zagrebu biti sunčano") == "Сутра ће у Загребу бити сунчано"
    assert to_cyrillic("Ljubljana, njegov džep") == "Љубљана, његов џеп"
    assert to_cyrillic("10 sati!") == "10 сати!"


def test_stop_words():
    assert is_stop("Stop.")
    assert is_stop("hou op")
    assert is_stop("Prekini!")
    assert not is_stop("stop de muziek en speel iets anders")
