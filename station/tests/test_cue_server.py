from __future__ import annotations

import json
import sys
import unittest
from http.client import HTTPConnection, HTTPResponse
from pathlib import Path
from unittest.mock import patch

_STATION_ROOT = Path(__file__).resolve().parents[1]
if str(_STATION_ROOT) not in sys.path:
    sys.path.insert(0, str(_STATION_ROOT))

from tava_station.cue_server import CueState, start_cue_server


class CueServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.enterContext(patch("tava_station.cue_server._HEARTBEAT_SECONDS", 0.1))
        self.state = CueState()
        self.server = start_cue_server("127.0.0.1", 0, self.state)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def get(self, path: str) -> HTTPResponse:
        connection = HTTPConnection(*self.server.server_address, timeout=2)
        self.addCleanup(connection.close)
        connection.request("GET", path)
        response = connection.getresponse()
        self.addCleanup(response.close)
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Cache-Control"), "no-store")
        return response

    def next_cue(self, response: HTTPResponse) -> dict:
        for _ in range(20):
            line = response.readline()
            self.assertTrue(line)
            if line.startswith(b"data: "):
                self.assertEqual(response.readline(), b"\n")
                return json.loads(line[6:])
        self.fail("No cue received")

    def test_stream_sends_only_display_fields_and_matches_snapshot(self) -> None:
        stream = self.get("/events")
        self.assertEqual(stream.getheader("Content-Type"), "text/event-stream")
        self.assertEqual(self.next_cue(stream)["tone"], "idle")
        self.assertEqual(stream.readline(), b": keepalive\n")
        label = "Example\ndata: 123"
        self.state.set_payload({
            "outcome": "on_time",
            "full_name": label,
            "chip_uid": "FFFFFFFF",
            "other": "private",
        })
        expected = {"tone": "ok", "title": "On time", "detail": label}
        self.assertEqual(self.next_cue(stream), expected)
        self.assertEqual(json.load(self.get("/cue")), expected)
        self.state.set_error()
        self.assertEqual(self.next_cue(stream)["tone"], "fail")

    def test_repeat_taps_and_reconnect_have_no_backlog(self) -> None:
        first = self.get("/events")
        self.assertEqual(self.next_cue(first)["tone"], "idle")
        for _ in range(2):
            self.state.set_payload({"outcome": "unknown_card", "chip_uid": "FFFFFFFF"})
            self.assertEqual(self.next_cue(first)["detail"], "FFFFFFFF")
        first.close()
        self.state.set_payload({"outcome": "on_time", "full_name": "Example"})
        self.state.set_error()
        second = self.get("/events")
        self.assertEqual(self.next_cue(second), json.load(self.get("/cue")))
        self.state.set_payload({"outcome": "late"})
        self.assertEqual(self.next_cue(second)["tone"], "late")
