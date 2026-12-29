"""The connection to the Command Center: the voice protocol of TDR 0030 over a WebSocket.

The satellite connects out (no open ports), proves itself with its device token in the first
frame, sends recognised text and receives the reply as it is written.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

PROTOCOL = 1
#: Close codes from the server (packages/contracts/src/voice.ts).
CLOSE_UNAUTHORIZED = 4401
CLOSE_REPLACED = 4409

log = logging.getLogger("acc_voice.client")


class Unauthorized(Exception):
    """The server no longer knows this satellite (removed, or paired again): pair it again."""


class Replaced(Exception):
    """Another copy of this satellite connected with the same pairing."""


class ReplyError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Reply:
    text: str
    model: str | None
    conversation_id: str | None


Status = Callable[[str], None]


class VoiceClient:
    def __init__(
        self,
        url: str,
        token: str,
        *,
        version: str,
        platform: str,
        backoff: Sequence[float] = (1, 2, 5, 10, 30),
        on_status: Status | None = None,
        on_announce: Callable[[str, str], None] | None = None,
    ) -> None:
        self._url = url
        self._token = token
        self._version = version
        self._platform = platform
        self._backoff = list(backoff)
        self._on_status = on_status or (lambda _s: None)
        #: Something the server says on its own (the daily briefing): text and language.
        self._on_announce = on_announce
        self._ws: ClientConnection | None = None
        self._ready = asyncio.Event()
        self._waiting: dict[str, asyncio.Queue[dict]] = {}
        self.device_name: str | None = None

    async def run(self) -> None:
        """Stays connected until cancelled; raises Unauthorized or Replaced when it must stop."""
        attempt = 0
        while True:
            try:
                async with connect(self._url, open_timeout=10, max_size=4 * 1024 * 1024) as ws:
                    await ws.send(
                        json.dumps(
                            {
                                "type": "hello",
                                "protocol": PROTOCOL,
                                "token": self._token,
                                "version": self._version,
                                "platform": self._platform,
                            }
                        )
                    )
                    welcome = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
                    if welcome.get("type") != "welcome":
                        raise ConnectionError("no welcome from the server")
                    self.device_name = welcome.get("deviceName")
                    self._ws = ws
                    self._ready.set()
                    attempt = 0
                    self._on_status("online")
                    async for raw in ws:
                        self._dispatch(json.loads(raw))
            except ConnectionClosed as closed:
                code = closed.rcvd.code if closed.rcvd else None
                if code == CLOSE_UNAUTHORIZED:
                    self._on_status("unauthorized")
                    raise Unauthorized from closed
                if code == CLOSE_REPLACED:
                    self._on_status("replaced")
                    raise Replaced from closed
            except (OSError, TimeoutError, ConnectionError) as exc:
                log.info("Connection failed: %s", exc)
            finally:
                self._ws = None
                self._ready.clear()
                self._fail_waiting()
            self._on_status("offline")
            delay = self._backoff[min(attempt, len(self._backoff) - 1)]
            attempt += 1
            await asyncio.sleep(delay)

    def _dispatch(self, frame: dict) -> None:
        if frame.get("type") == "announce":
            text = str(frame.get("text") or "").strip()
            if text and self._on_announce is not None:
                self._on_announce(text, str(frame.get("language") or "en"))
            return
        queue = self._waiting.get(str(frame.get("id")))
        if queue is not None:
            queue.put_nowait(frame)

    def _fail_waiting(self) -> None:
        for queue in self._waiting.values():
            queue.put_nowait(
                {"type": "reply.error", "code": "offline", "message": "Lost the connection."}
            )

    async def wait_online(self, timeout: float) -> bool:
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._ready.wait(), timeout)
        return self._ready.is_set()

    async def ask(
        self,
        text: str,
        language: str | None,
        on_delta: Callable[[str], Awaitable[None] | None] | None = None,
        *,
        request_id: str | None = None,
    ) -> Reply:
        """Sends a request and returns the finished reply; raises ReplyError when it fails."""
        if not await self.wait_online(5) or self._ws is None:
            raise ReplyError("offline", "The Command Center is not reachable.")
        rid = request_id or uuid.uuid4().hex
        queue: asyncio.Queue[dict] = asyncio.Queue()
        self._waiting[rid] = queue
        conversation_id: str | None = None
        try:
            await self._ws.send(
                json.dumps({"type": "utterance", "id": rid, "text": text, "language": language})
            )
            while True:
                frame = await queue.get()
                kind = frame.get("type")
                if kind == "reply.start":
                    conversation_id = frame.get("conversationId")
                elif kind == "reply.delta" and on_delta is not None:
                    result = on_delta(frame.get("text", ""))
                    if asyncio.iscoroutine(result):
                        await result
                elif kind == "reply.done":
                    return Reply(frame.get("text", ""), frame.get("model"), conversation_id)
                elif kind == "reply.error":
                    raise ReplyError(frame.get("code", "error"), frame.get("message", "Error"))
        finally:
            self._waiting.pop(rid, None)

    async def report_action(self, action: str, ok: bool, detail: str | None) -> None:
        """Tells the Command Center a computer action was carried out, for its audit log."""
        if self._ws is not None:
            frame = {"type": "action", "action": action, "ok": ok, "detail": detail}
            await self._ws.send(json.dumps(frame))

    async def stop(self, request_id: str) -> None:
        """Asks the server to stop a reply (its partial text is kept in the conversation)."""
        if self._ws is not None:
            await self._ws.send(json.dumps({"type": "stop", "id": request_id}))
