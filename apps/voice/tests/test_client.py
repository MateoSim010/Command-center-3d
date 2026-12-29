"""The protocol client against a small fake of the Command Center's voice endpoint."""

import asyncio
import json

import pytest
from websockets.asyncio.server import serve

from acc_voice.client import ReplyError, Unauthorized, VoiceClient

TOKEN = "t" * 43


async def fake_server(ws):
    hello = json.loads(await ws.recv())
    if hello.get("token") != TOKEN or hello.get("protocol") != 1:
        await ws.close(4401, "unknown satellite")
        return
    await ws.send(json.dumps({"type": "welcome", "deviceId": "d1", "deviceName": "Desk"}))
    async for raw in ws:
        frame = json.loads(raw)
        rid = frame["id"]
        if frame["type"] != "utterance":
            continue
        if frame["text"] == "fail":
            await ws.send(
                json.dumps(
                    {
                        "type": "reply.error",
                        "id": rid,
                        "code": "budget_exceeded",
                        "message": "Over budget",
                    }
                )
            )
            continue
        await ws.send(json.dumps({"type": "reply.start", "id": rid, "conversationId": "c1"}))
        for part in ["Het is ", "tien uur", f" ({frame['language']})."]:
            await ws.send(json.dumps({"type": "reply.delta", "id": rid, "text": part}))
        text = f"Het is tien uur ({frame['language']})."
        await ws.send(json.dumps({"type": "reply.done", "id": rid, "text": text, "model": "m"}))


def run(coro):
    return asyncio.run(asyncio.wait_for(coro, 10))


def test_asks_and_streams_the_reply():
    async def scenario():
        async with serve(fake_server, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            statuses = []
            client = VoiceClient(
                f"ws://127.0.0.1:{port}",
                TOKEN,
                version="0.1.0",
                platform="win32",
                on_status=statuses.append,
            )
            task = asyncio.create_task(client.run())
            deltas = []
            reply = await client.ask("Hoe laat is het?", "nl", deltas.append)
            assert reply.text == "Het is tien uur (nl)."
            assert reply.conversation_id == "c1" and reply.model == "m"
            assert "".join(deltas) == reply.text
            assert client.device_name == "Desk" and statuses[0] == "online"

            with pytest.raises(ReplyError) as failed:
                await client.ask("fail", "nl")
            assert failed.value.code == "budget_exceeded"
            task.cancel()

    run(scenario())


def test_stops_for_good_when_the_server_no_longer_knows_the_satellite():
    async def scenario():
        async with serve(fake_server, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            client = VoiceClient(
                f"ws://127.0.0.1:{port}",
                "x" * 43,
                version="0.1.0",
                platform="win32",
                backoff=[0.01],
            )
            with pytest.raises(Unauthorized):
                await client.run()

    run(scenario())


def test_reports_offline_when_the_server_cannot_be_reached():
    async def scenario():
        client = VoiceClient(
            "ws://127.0.0.1:9/api/v1/voice/connect",
            TOKEN,
            version="0.1.0",
            platform="win32",
            backoff=[0.01],
        )
        task = asyncio.create_task(client.run())
        with pytest.raises(ReplyError) as failed:
            await client.ask("Hallo", "nl")
        assert failed.value.code == "offline"
        task.cancel()

    run(scenario())


def test_says_what_the_server_announces_without_a_request():
    async def announcing(ws):
        await ws.recv()
        await ws.send(json.dumps({"type": "welcome", "deviceId": "d1", "deviceName": "Desk"}))
        await ws.send(
            json.dumps(
                {
                    "type": "announce",
                    "id": "a1",
                    "text": "Je dagelijkse briefing.",
                    "language": "nl",
                }
            )
        )
        await ws.send(json.dumps({"type": "announce", "id": "a2", "text": "  ", "language": "nl"}))
        await ws.wait_closed()

    async def scenario():
        async with serve(announcing, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            heard: list[tuple[str, str]] = []
            got = asyncio.Event()

            def on_announce(text, language):
                heard.append((text, language))
                got.set()

            client = VoiceClient(
                f"ws://127.0.0.1:{port}",
                TOKEN,
                version="0.1.0",
                platform="win32",
                on_announce=on_announce,
            )
            task = asyncio.create_task(client.run())
            await asyncio.wait_for(got.wait(), 5)
            await asyncio.sleep(0.1)
            # An empty announcement says nothing.
            assert heard == [("Je dagelijkse briefing.", "nl")]
            task.cancel()

    run(scenario())
