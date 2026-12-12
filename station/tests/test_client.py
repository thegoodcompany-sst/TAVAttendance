from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from typing import Any, Callable
from unittest.mock import patch

_STATION_ROOT = Path(__file__).resolve().parents[1]
if str(_STATION_ROOT) not in sys.path:
    sys.path.insert(0, str(_STATION_ROOT))

import httpx

from tava_station.client import StationAuthError, StationClient
from tava_station.cue_server import CueState
from tava_station.main import EXIT_AUTH_EXHAUSTED, _tap, main

_URL = "https://station.local.invalid"
_ANON_KEY = "anon-key"
_TAP_PATH = "/rest/v1/rpc/arrival_station_tap"
_TOKEN_PATH = "/auth/v1/token"


class RecordingTransport(httpx.BaseTransport):
    """MockTransport that records requests and answers from a handler."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response]) -> None:
        self._handler = handler
        self.probe = lambda request: httpx.Response(200, json={"outcome": "unknown_card"})
        self.requests: list[httpx.Request] = []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.requests.append(request)
        if request.url.path == _TAP_PATH and json.loads(request.content) == {"p_chip_uid": None}:
            return self.probe(request)
        return self._handler(request)

    @property
    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]


def _auth_payload(access_token: str, refresh_token: str | None = "refresh-0") -> dict[str, Any]:
    payload: dict[str, Any] = {
        "access_token": access_token,
        "user": {"id": "station-user-id"},
    }
    if refresh_token is not None:
        payload["refresh_token"] = refresh_token
    return payload


def _client(transport: RecordingTransport, **kwargs: Any) -> StationClient:
    return StationClient(
        _URL,
        _ANON_KEY,
        http_client=httpx.Client(transport=transport),
        **kwargs,
    )


def _tap_ok() -> httpx.Response:
    return httpx.Response(200, json={"outcome": "on_time", "full_name": "Alex Tan"})


def _unauthorized() -> httpx.Response:
    return httpx.Response(401, json={"message": "JWT expired"})


def _assert_signed_out(test: unittest.TestCase, client: StationClient) -> None:
    test.assertIsNone(client.user_id)
    for field in ("_access_token", "_refresh_token", "_email", "_password"):
        test.assertIsNone(getattr(client, field), field)
    with test.assertRaises(StationAuthError):
        client.tap("04A1B2C3")


class SignInTests(unittest.TestCase):
    def test_sign_in_keeps_refresh_token_and_returns_user(self) -> None:
        transport = RecordingTransport(lambda request: httpx.Response(200, json=_auth_payload("a1")))
        client = _client(transport)

        user_id = client.sign_in("station@local.tava.invalid", "secret")

        self.assertEqual(user_id, "station-user-id")
        self.assertEqual(transport.paths, [_TOKEN_PATH, _TAP_PATH])
        self.assertEqual(transport.requests[0].url.params["grant_type"], "password")
        self.assertEqual(json.loads(transport.requests[1].content), {"p_chip_uid": None})
        self.assertEqual(transport.requests[1].headers["Authorization"], "Bearer a1")

    def test_only_exact_probe_response_permits_storing_a_session(self) -> None:
        for response in (
            httpx.Response(403, json={"code": "42501"}),
            httpx.Response(400, json={"code": "P0001"}),
            httpx.Response(503, json={"outcome": "unknown_card"}),
            httpx.Response(200, json={"outcome": "unknown_card", "chip_uid": "FFFFFFFF"}),
            httpx.Response(200, content=b"invalid"),
            _tap_ok(),
        ):
            with self.subTest(status=response.status_code):
                transport = RecordingTransport(lambda req: httpx.Response(200, json=_auth_payload("a1")))
                client = _client(transport)
                client.sign_in("station@local.tava.invalid", "secret")
                transport.probe = lambda req: response
                with self.assertRaises(StationAuthError):
                    client.sign_in("other@local.tava.invalid", "other-secret")
                _assert_signed_out(self, client)
                self.assertEqual(transport.paths, [_TOKEN_PATH, _TAP_PATH] * 2)

    def test_invalid_auth_payload_does_not_reach_rpc(self) -> None:
        for payload in (
            None, {}, {"access_token": "a1"}, _auth_payload(""),
            {**_auth_payload("a1"), "refresh_token": 1},
        ):
            transport = RecordingTransport(lambda req: httpx.Response(200, json=payload))
            client = _client(transport)
            with self.assertRaises(StationAuthError):
                client.sign_in("station@local.tava.invalid", "secret")
            _assert_signed_out(self, client)
            self.assertEqual(transport.paths, [_TOKEN_PATH])

    def test_steady_state_one_request_per_card_and_revocation_discards_session(self) -> None:
        for status in (400, 403):
            replies = iter((
                httpx.Response(200, json=_auth_payload("a1")),
                _tap_ok(),
                httpx.Response(status, text="sensitive"),
            ))
            transport = RecordingTransport(lambda req: next(replies))
            client = _client(transport)
            client.sign_in("station@local.tava.invalid", "secret")
            transport.requests.clear()
            client.tap("04A1B2C3")
            with self.assertRaises(StationAuthError) as error:
                client.tap("04A1B2C3")
            self.assertNotIn("sensitive", str(error.exception))
            self.assertTrue(client.auth_exhausted)
            _assert_signed_out(self, client)
            self.assertEqual(transport.paths, [_TAP_PATH, _TAP_PATH])

    def test_tap_requires_sign_in(self) -> None:
        transport = RecordingTransport(lambda request: _tap_ok())
        client = _client(transport)

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(transport.requests, [])


class TokenRefreshTests(unittest.TestCase):
    def test_tap_refreshes_once_on_401_and_retries(self) -> None:
        taps = {"count": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == _TOKEN_PATH:
                grant = request.url.params["grant_type"]
                if grant == "password":
                    return httpx.Response(200, json=_auth_payload("a1"))
                self.assertEqual(grant, "refresh_token")
                self.assertEqual(json.loads(request.content), {"refresh_token": "refresh-0"})
                return httpx.Response(200, json=_auth_payload("a2", refresh_token="refresh-1"))
            taps["count"] += 1
            if taps["count"] == 1:
                return _unauthorized()
            return _tap_ok()

        transport = RecordingTransport(handler)
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()

        payload = client.tap("04A1B2C3")

        self.assertEqual(payload["outcome"], "on_time")
        self.assertEqual(transport.paths, [_TAP_PATH, _TOKEN_PATH, _TAP_PATH, _TAP_PATH])
        self.assertEqual(transport.requests[0].headers["Authorization"], "Bearer a1")
        self.assertEqual(transport.requests[2].headers["Authorization"], "Bearer a2")
        self.assertEqual(json.loads(transport.requests[2].content), {"p_chip_uid": None})
        self.assertEqual(transport.requests[3].headers["Authorization"], "Bearer a2")
        self.assertEqual(json.loads(transport.requests[3].content), {"p_chip_uid": "04A1B2C3"})
        self.assertEqual(client.consecutive_auth_failures, 0)

    def test_rejected_refresh_token_falls_back_to_password_sign_in(self) -> None:
        taps = {"count": 0}
        grants: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == _TOKEN_PATH:
                grant = request.url.params["grant_type"]
                grants.append(grant)
                if grant == "refresh_token":
                    return httpx.Response(400, json={"error": "invalid_grant"})
                return httpx.Response(200, json=_auth_payload("a3", refresh_token="refresh-2"))
            taps["count"] += 1
            if taps["count"] == 1:
                return _unauthorized()
            return _tap_ok()

        transport = RecordingTransport(handler)
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()
        grants.clear()

        payload = client.tap("04A1B2C3")

        self.assertEqual(payload["outcome"], "on_time")
        self.assertEqual(grants, ["refresh_token", "password"])
        self.assertEqual(transport.paths, [_TAP_PATH, _TOKEN_PATH, _TOKEN_PATH, _TAP_PATH, _TAP_PATH])
        self.assertEqual(transport.requests[3].headers["Authorization"], "Bearer a3")
        self.assertEqual(json.loads(transport.requests[3].content), {"p_chip_uid": None})

    def test_reauth_does_not_switch_accounts_or_retry_card_after_role_loss(self) -> None:
        for fallback in (False, True):
            for changed_user in (False, True):
                with self.subTest(fallback=fallback, changed_user=changed_user):
                    candidate = _auth_payload("a2")
                    if changed_user:
                        candidate["user"]["id"] = "other"
                    replies = iter((
                        httpx.Response(200, json=_auth_payload("a1")),
                        _unauthorized(),
                        *([_unauthorized()] if fallback else []),
                        httpx.Response(200, json=candidate),
                    ))
                    transport = RecordingTransport(lambda req: next(replies))
                    client = _client(transport)
                    client.sign_in("station@local.tava.invalid", "secret")
                    transport.requests.clear()
                    transport.probe = lambda req: httpx.Response(403)
                    with self.assertRaises(StationAuthError):
                        client.tap("04A1B2C3")
                    _assert_signed_out(self, client)
                    expected = [_TAP_PATH, _TOKEN_PATH]
                    if fallback:
                        expected.append(_TOKEN_PATH)
                    if not changed_user:
                        expected.append(_TAP_PATH)
                    self.assertEqual(transport.paths, expected)

    def test_refresh_is_attempted_only_once_per_tap(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == _TOKEN_PATH:
                return httpx.Response(200, json=_auth_payload("a2"))
            return _unauthorized()

        transport = RecordingTransport(handler)
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")

        self.assertEqual(transport.paths, [_TAP_PATH, _TOKEN_PATH, _TAP_PATH, _TAP_PATH])
        self.assertEqual(client.consecutive_auth_failures, 1)

    def test_offline_during_probe_cannot_reuse_rotated_session(self) -> None:
        def offline(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("sensitive")

        replies = iter((
            httpx.Response(200, json=_auth_payload("a1")),
            _unauthorized(),
            httpx.Response(200, json=_auth_payload("a2", "refresh-1")),
        ))
        transport = RecordingTransport(lambda req: next(replies))
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()
        transport.probe = offline
        with self.assertRaises(StationAuthError) as error:
            client.tap("04A1B2C3")
        self.assertNotIn("sensitive", str(error.exception))
        _assert_signed_out(self, client)
        self.assertTrue(client.auth_exhausted)
        self.assertEqual(transport.paths, [_TAP_PATH, _TOKEN_PATH, _TAP_PATH])


def _expiring_client(
    *, max_consecutive_auth_failures: int = 3
) -> tuple[RecordingTransport, StationClient]:
    """Signed-in station whose token is rejected and cannot be refreshed."""
    state = {"signed_in": False}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == _TOKEN_PATH and not state["signed_in"]:
            state["signed_in"] = True
            return httpx.Response(200, json=_auth_payload("a1"))
        return _unauthorized()

    transport = RecordingTransport(handler)
    client = _client(transport, max_consecutive_auth_failures=max_consecutive_auth_failures)
    client.sign_in("station@local.tava.invalid", "secret")
    transport.requests.clear()
    return transport, client


class ConsecutiveAuthFailureTests(unittest.TestCase):
    def test_repeated_401_counts_failures_until_exhausted(self) -> None:
        transport, client = _expiring_client()

        for expected in (1, 2):
            with self.assertRaises(StationAuthError):
                client.tap("04A1B2C3")
            self.assertEqual(client.consecutive_auth_failures, expected)
            self.assertFalse(client.auth_exhausted)

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 3)
        self.assertTrue(client.auth_exhausted)
        self.assertTrue(transport.paths)

    def test_successful_tap_resets_consecutive_failures(self) -> None:
        outcome = {"unauthorized": True}

        def handler(request: httpx.Request) -> httpx.Response:
            if not outcome["unauthorized"]:
                return _tap_ok()
            if request.url.path == _TOKEN_PATH and request.url.params["grant_type"] == "password":
                return httpx.Response(200, json=_auth_payload("a1"))
            return _unauthorized()

        transport = RecordingTransport(handler)
        client = _client(transport, max_consecutive_auth_failures=3)
        client.sign_in("station@local.tava.invalid", "secret")

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 1)

        outcome["unauthorized"] = False
        client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 0)

    def test_other_errors_do_not_count_as_auth_failures(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == _TOKEN_PATH:
                return httpx.Response(200, json=_auth_payload("a1"))
            return httpx.Response(500, json={"message": "boom"})

        transport = RecordingTransport(handler)
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()

        with self.assertRaises(RuntimeError) as error:
            client.tap("04A1B2C3")
        self.assertNotIn("boom", str(error.exception))
        self.assertEqual(client.consecutive_auth_failures, 0)
        self.assertEqual(transport.paths, [_TAP_PATH])

    def test_transient_refresh_failure_retries_next_tap_without_password_fallback(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == _TAP_PATH:
                return _unauthorized()
            if request.url.params["grant_type"] == "password":
                return httpx.Response(200, json=_auth_payload("a1"))
            raise httpx.ConnectError("sensitive")

        transport = RecordingTransport(handler)
        client = _client(transport)
        client.sign_in("station@local.tava.invalid", "secret")
        transport.requests.clear()
        for _ in range(2):
            with self.assertRaises(StationAuthError) as error:
                client.tap("04A1B2C3")
            self.assertNotIn("sensitive", str(error.exception))
            self.assertFalse(client.auth_exhausted)
        self.assertEqual(transport.paths, [_TAP_PATH, _TOKEN_PATH] * 2)


class StubClient:
    def __init__(self, exhausted: bool) -> None:
        self.auth_exhausted = exhausted
        self.consecutive_auth_failures = 3 if exhausted else 1

    def tap(self, chip_uid: str) -> dict[str, Any]:
        raise StationAuthError("nope")


class StationLoopExitTests(unittest.TestCase):
    def test_startup_offline_exits_without_retrying_or_logging_exception(self) -> None:
        with (
            patch("tava_station.main.load_config"),
            patch("tava_station.main.StationClient") as factory,
            patch("tava_station.main.start_cue_server") as server,
            self.assertLogs("tava.station", level="ERROR") as logs,
        ):
            factory.return_value.sign_in.side_effect = httpx.ConnectError("sensitive")
            self.assertEqual(main(["--once", "04A1B2C3"]), EXIT_AUTH_EXHAUSTED)
            factory.return_value.sign_in.assert_called_once()
            factory.return_value.tap.assert_not_called()
            server.assert_not_called()
        self.assertNotIn("sensitive", str(logs.output))

    def test_no_raw_outcome_or_exception_in_logs(self) -> None:
        with patch("tava_station.main.StationClient") as factory, self.assertLogs("tava.station") as logs:
            client = factory.return_value
            client.auth_exhausted = False
            client.tap.side_effect = [{"outcome": "sensitive"}, RuntimeError("sensitive")]
            self.assertEqual(_tap(client, CueState(), "04A1B2C3"), 1)
            self.assertEqual(_tap(client, CueState(), "04A1B2C3"), 2)
        self.assertNotIn("sensitive", str(logs.output))

    def test_tap_exits_for_restart_once_auth_is_exhausted(self) -> None:
        state = CueState()

        code = _tap(StubClient(exhausted=True), state, "04A1B2C3")  # type: ignore[arg-type]

        self.assertEqual(code, EXIT_AUTH_EXHAUSTED)
        self.assertEqual(state.snapshot().tone, "fail")
        self.assertEqual(state.snapshot().title, "Could not sign in")

    def test_tap_keeps_running_while_auth_can_recover(self) -> None:
        code = _tap(StubClient(exhausted=False), CueState(), "04A1B2C3")  # type: ignore[arg-type]

        self.assertEqual(code, 2)
        self.assertNotEqual(code, EXIT_AUTH_EXHAUSTED)


if __name__ == "__main__":
    unittest.main()
