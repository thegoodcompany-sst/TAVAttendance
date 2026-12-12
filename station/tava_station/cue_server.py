from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from tava_station.cues import Cue, cue_for_payload

_STATIC = Path(__file__).with_name("static")
_IDLE = Cue("idle", "Tap card", "Hold the card on the reader.")
_HEARTBEAT_SECONDS = 5


def _cue_json(cue: Cue) -> bytes:
    return json.dumps({"tone": cue.tone, "title": cue.title, "detail": cue.detail}).encode()


class CueState:
    def __init__(self) -> None:
        self._changed = threading.Condition()
        self._cue = _IDLE

    def set_payload(self, payload: dict) -> Cue:
        return self._publish(cue_for_payload(payload))

    def set_error(self) -> Cue:
        return self._publish(Cue("fail", "Could not sign in", "Use paper and tell a tutor."))

    def _publish(self, cue: Cue) -> Cue:
        with self._changed:
            self._cue = cue
            self._changed.notify_all()
        return cue

    def snapshot(self) -> Cue:
        with self._changed:
            return self._cue

    def wait_for_change(self, previous: Cue, timeout: float) -> Cue:
        with self._changed:
            # Two taps can have identical text. Keep only the current cue, never a history.
            self._changed.wait_for(lambda: self._cue is not previous, timeout)
            return self._cue


def start_cue_server(host: str, port: int, state: CueState) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            if self.path in ("/", "/index.html"):
                body = (_STATIC / "index.html").read_bytes()
                self._send(200, "text/html; charset=utf-8", body)
                return
            if self.path == "/cue":
                self._send(200, "application/json", _cue_json(state.snapshot()))
                return
            if self.path == "/events":
                self._stream_cues()
                return
            self._send(404, "text/plain", b"not found")

        def _stream_cues(self) -> None:
            self.connection.settimeout(_HEARTBEAT_SECONDS)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            cue = state.snapshot()
            try:
                self.wfile.write(b"retry: 1000\n\n")
                while True:
                    self.wfile.write(b"data: " + _cue_json(cue) + b"\n\n")
                    while (latest := state.wait_for_change(cue, _HEARTBEAT_SECONDS)) is cue:
                        self.wfile.write(b": keepalive\n\n")
                    cue = latest
            except OSError:
                return  # Browser closed or stopped reading.

        def _send(self, status: int, content_type: str, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer((host, port), Handler)
    thread = threading.Thread(target=server.serve_forever, name="tava-cue", daemon=True)
    thread.start()
    return server
