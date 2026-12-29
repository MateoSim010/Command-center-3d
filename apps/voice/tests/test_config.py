import json

import httpx
import pytest

from acc_voice import config as cfg


@pytest.fixture(autouse=True)
def isolated_home(tmp_path, monkeypatch):
    monkeypatch.setenv("ACC_VOICE_HOME", str(tmp_path))
    monkeypatch.delenv("ACC_VOICE_CONFIG", raising=False)
    return tmp_path


def test_defaults_before_pairing():
    config = cfg.load()
    assert not config.paired
    assert config.wake_word == "Jarvis"
    assert config.voices["hr"].startswith("sr_RS")


def test_pairing_stores_the_token_and_asks_for_a_voice_device(isolated_home):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["headers"] = request.headers
        seen["body"] = json.loads(request.content)
        return httpx.Response(201, json={"device": {"id": "d1", "name": "Desk"}, "token": "t" * 43})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    config = cfg.pair("http://localhost:3000/", "abcd-efgh", "Desk", client=client)
    assert seen["url"] == "http://localhost:3000/api/v1/devices/pair"
    assert seen["headers"]["x-acc-request"] == "1"
    assert seen["body"]["kind"] == "voice"
    assert seen["body"]["code"] == "abcd-efgh"
    assert config.paired and config.device_name == "Desk"

    path = cfg.save(config)
    assert path.parent == isolated_home
    again = cfg.load()
    assert again.token == "t" * 43 and again.server_url == "http://localhost:3000"


def test_pairing_reports_the_servers_reason():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400, json={"error": {"code": "invalid_pairing_code", "message": "Code expired"}}
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    with pytest.raises(cfg.PairingError, match="Code expired"):
        cfg.pair("http://localhost:3000", "abcd-efgh", client=client)


def test_saved_voices_keep_new_defaults(isolated_home):
    (isolated_home / "config.json").write_text(
        json.dumps({"voices": {"nl": "nl_BE-nathalie-medium"}, "unknown_setting": 1})
    )
    config = cfg.load()
    assert config.voices["nl"] == "nl_BE-nathalie-medium"
    assert config.voices["en"] == cfg.DEFAULT_VOICES["en"]


def test_the_old_default_english_voice_becomes_the_butler_voice(isolated_home):
    (isolated_home / "config.json").write_text(
        json.dumps({"voices": {"en": "en_US-lessac-medium", "nl": "nl_NL-ronnie-medium"}})
    )
    config = cfg.load()
    assert config.voices["en"] == "en_GB-alan-medium"
    # A voice the owner chose stays.
    (isolated_home / "config.json").write_text(json.dumps({"voices": {"en": "en_US-ryan-high"}}))
    assert cfg.load().voices["en"] == "en_US-ryan-high"
    assert cfg.load().barge_in is True


def test_choosing_a_voice_and_interrupting(isolated_home, capsys):
    from acc_voice.cli import main

    assert main(["set-voice", "en", "en_GB-northern_english_male-medium"]) == 0
    assert cfg.load().voices["en"] == "en_GB-northern_english_male-medium"
    assert main(["set-voice", "en", "../evil"]) == 1
    assert main(["interrupt", "off"]) == 0
    assert cfg.load().barge_in is False
    assert main(["interrupt", "on", "--level", "0.05"]) == 0
    assert cfg.load().barge_in_level == 0.05
    assert main(["interrupt", "on", "--level", "3"]) == 1
    capsys.readouterr()


def test_websocket_address_follows_the_app_origin():
    assert cfg.connect_url("http://localhost:3000") == "ws://localhost:3000/api/v1/voice/connect"
    assert cfg.connect_url("https://cc.example/") == "wss://cc.example/api/v1/voice/connect"
    with pytest.raises(ValueError):
        cfg.connect_url("ftp://x")
