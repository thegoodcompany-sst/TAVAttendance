from __future__ import annotations

import json
import sys
import types
import unittest
from pathlib import Path
from typing import Any, Callable

_STATION_ROOT = Path(__file__).resolve().parents[1]
if str(_STATION_ROOT) not in sys.path:
    sys.path.insert(0, str(_STATION_ROOT))

try:
    import httpx
except ModuleNotFoundError:  # the CI runner installs no dependencies
    httpx = types.ModuleType("httpx")

    class _HTTPError(Exception):
        pass

    class _HTTPStatusError(_HTTPError):
        def __init__(
            self, message: str, *, request: Any = None, response: Any = None
        ) -> None:
            super().__init__(message)
            self.request = request
            self.response = response

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            raise AssertionError("Tests always inject an http_client.")

    httpx.HTTPError = _HTTPError  # type: ignore[attr-defined]
    httpx.HTTPStatusError = _HTTPStatusError  # type: ignore[attr-defined]
    httpx.Client = _Client  # type: ignore[attr-defined]
    sys.modules["httpx"] = httpx

from tava_station.client import StationAuthError, StationClient
from tava_station.cue_server import CueState
from tava_station.main import EXIT_AUTH_EXHAUSTED, _tap

_URL = "https://station.local.invalid"
_ANON_KEY = "anon-key"
_TAP_PATH = "/rest/v1/rpc/arrival_station_tap"
_TOKEN_PATH = "/auth/v1/token"


class FakeResponse:
    def __init__(self, status_code: int, payload: Any = None) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = json.dumps(payload) if payload is not None else ""
        self.request: Any = None

    def json(self) -> Any:
        return self._payload

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise httpx.HTTPStatusError("error", request=self.request, response=self)


class FakeHttp:
    """Stands in for httpx.Client: records calls, answers from a handler."""

    def __init__(self, handler: Callable[[str, dict[str, Any]], FakeResponse]) -> None:
        self._handler = handler
        self.calls: list[dict[str, Any]] = []

    def post(
        self,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        json: Any = None,
        timeout: float | None = None,
    ) -> FakeResponse:
        call = {
            "path": url.removeprefix(_URL),
            "params": params or {},
            "headers": headers or {},
            "json": json,
        }
        self.calls.append(call)
        response = self._handler(call["path"], call)
        response.request = url
        return response

    @property
    def paths(self) -> list[str]:
        return [call["path"] for call in self.calls]


def _auth_payload(access_token: str, refresh_token: str | None = "refresh-0") -> dict[str, Any]:
    payload: dict[str, Any] = {
        "access_token": access_token,
        "user": {"id": "station-user-id"},
    }
    if refresh_token is not None:
        payload["refresh_token"] = refresh_token
    return payload


def _tap_ok() -> FakeResponse:
    return FakeResponse(200, {"outcome": "on_time", "full_name": "Alex Tan"})


def _unauthorized() -> FakeResponse:
    return FakeResponse(401, {"message": "JWT expired"})


def _client(http: FakeHttp, **kwargs: Any) -> StationClient:
    return StationClient(_URL, _ANON_KEY, http_client=http, **kwargs)  # type: ignore[arg-type]


class SignInTests(unittest.TestCase):
    def test_sign_in_returns_user_and_uses_password_grant(self) -> None:
        http = FakeHttp(lambda path, call: FakeResponse(200, _auth_payload("a1")))
        client = _client(http)

        user_id = client.sign_in("station@local.tava.invalid", "secret")

        self.assertEqual(user_id, "station-user-id")
        self.assertEqual(http.paths, [_TOKEN_PATH])
        self.assertEqual(http.calls[0]["params"], {"grant_type": "password"})
        self.assertEqual(http.calls[0]["json"], {"email": "station@local.tava.invalid", "password": "secret"})

    def test_tap_requires_sign_in(self) -> None:
        http = FakeHttp(lambda path, call: _tap_ok())
        client = _client(http)

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(http.calls, [])


class TokenRefreshTests(unittest.TestCase):
    def test_tap_refreshes_once_on_401_and_retries_with_the_new_token(self) -> None:
        taps = {"count": 0}

        def handler(path: str, call: dict[str, Any]) -> FakeResponse:
            if path == _TOKEN_PATH:
                if call["params"]["grant_type"] == "password":
                    return FakeResponse(200, _auth_payload("a1"))
                self.assertEqual(call["params"]["grant_type"], "refresh_token")
                self.assertEqual(call["json"], {"refresh_token": "refresh-0"})
                return FakeResponse(200, _auth_payload("a2", refresh_token="refresh-1"))
            taps["count"] += 1
            return _unauthorized() if taps["count"] == 1 else _tap_ok()

        http = FakeHttp(handler)
        client = _client(http)
        client.sign_in("station@local.tava.invalid", "secret")
        http.calls.clear()

        payload = client.tap("04A1B2C3")

        self.assertEqual(payload["outcome"], "on_time")
        self.assertEqual(http.paths, [_TAP_PATH, _TOKEN_PATH, _TAP_PATH])
        self.assertEqual(http.calls[0]["headers"]["Authorization"], "Bearer a1")
        self.assertEqual(http.calls[2]["headers"]["Authorization"], "Bearer a2")
        self.assertEqual(client.consecutive_auth_failures, 0)

    def test_rejected_refresh_token_falls_back_to_password_sign_in(self) -> None:
        taps = {"count": 0}
        grants: list[str] = []

        def handler(path: str, call: dict[str, Any]) -> FakeResponse:
            if path == _TOKEN_PATH:
                grant = call["params"]["grant_type"]
                grants.append(grant)
                if grant == "refresh_token":
                    return FakeResponse(400, {"error": "invalid_grant"})
                return FakeResponse(200, _auth_payload("a3", refresh_token="refresh-2"))
            taps["count"] += 1
            return _unauthorized() if taps["count"] == 1 else _tap_ok()

        http = FakeHttp(handler)
        client = _client(http)
        client.sign_in("station@local.tava.invalid", "secret")
        http.calls.clear()
        grants.clear()

        payload = client.tap("04A1B2C3")

        self.assertEqual(payload["outcome"], "on_time")
        self.assertEqual(grants, ["refresh_token", "password"])
        self.assertEqual(http.paths, [_TAP_PATH, _TOKEN_PATH, _TOKEN_PATH, _TAP_PATH])
        self.assertEqual(http.calls[3]["headers"]["Authorization"], "Bearer a3")

    def test_refresh_is_attempted_only_once_per_tap(self) -> None:
        def handler(path: str, call: dict[str, Any]) -> FakeResponse:
            if path == _TOKEN_PATH:
                if call["params"]["grant_type"] == "password":
                    return FakeResponse(200, _auth_payload("a1"))
                return FakeResponse(200, _auth_payload("a2"))
            return _unauthorized()

        http = FakeHttp(handler)
        client = _client(http)
        client.sign_in("station@local.tava.invalid", "secret")
        http.calls.clear()

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")

        self.assertEqual(http.paths, [_TAP_PATH, _TOKEN_PATH, _TAP_PATH])
        self.assertEqual(client.consecutive_auth_failures, 1)


def _expiring_client(
    *, max_consecutive_auth_failures: int = 3
) -> tuple[FakeHttp, StationClient]:
    """A signed-in station whose token is rejected and cannot be refreshed."""
    state = {"signed_in": False}

    def handler(path: str, call: dict[str, Any]) -> FakeResponse:
        if path == _TOKEN_PATH and not state["signed_in"]:
            state["signed_in"] = True
            return FakeResponse(200, _auth_payload("a1"))
        return _unauthorized()

    http = FakeHttp(handler)
    client = _client(http, max_consecutive_auth_failures=max_consecutive_auth_failures)
    client.sign_in("station@local.tava.invalid", "secret")
    http.calls.clear()
    return http, client


class ConsecutiveAuthFailureTests(unittest.TestCase):
    def test_repeated_401_counts_failures_until_exhausted(self) -> None:
        http, client = _expiring_client()

        for expected in (1, 2):
            with self.assertRaises(StationAuthError):
                client.tap("04A1B2C3")
            self.assertEqual(client.consecutive_auth_failures, expected)
            self.assertFalse(client.auth_exhausted)

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 3)
        self.assertTrue(client.auth_exhausted)
        self.assertTrue(http.calls)

    def test_successful_tap_resets_consecutive_failures(self) -> None:
        expired = {"value": True}

        def handler(path: str, call: dict[str, Any]) -> FakeResponse:
            if not expired["value"]:
                return _tap_ok()
            if path == _TOKEN_PATH and call["params"]["grant_type"] == "password":
                return FakeResponse(200, _auth_payload("a1"))
            return _unauthorized()

        http = FakeHttp(handler)
        client = _client(http)
        client.sign_in("station@local.tava.invalid", "secret")

        with self.assertRaises(StationAuthError):
            client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 1)

        expired["value"] = False
        client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 0)

    def test_other_errors_do_not_count_as_auth_failures(self) -> None:
        def handler(path: str, call: dict[str, Any]) -> FakeResponse:
            if path == _TOKEN_PATH:
                return FakeResponse(200, _auth_payload("a1"))
            return FakeResponse(500, {"message": "boom"})

        http = FakeHttp(handler)
        client = _client(http)
        client.sign_in("station@local.tava.invalid", "secret")
        http.calls.clear()

        with self.assertRaises(RuntimeError):
            client.tap("04A1B2C3")
        self.assertEqual(client.consecutive_auth_failures, 0)
        self.assertEqual(http.paths, [_TAP_PATH])


class StubClient:
    def __init__(self, exhausted: bool) -> None:
        self.auth_exhausted = exhausted
        self.consecutive_auth_failures = 3 if exhausted else 1

    def tap(self, chip_uid: str) -> dict[str, Any]:
        raise StationAuthError("nope")


class StationLoopExitTests(unittest.TestCase):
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
