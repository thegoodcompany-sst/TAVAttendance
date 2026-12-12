from __future__ import annotations

import logging
from typing import Any, NoReturn

import httpx

log = logging.getLogger("tava.station.auth")

DEFAULT_MAX_CONSECUTIVE_AUTH_FAILURES = 3


class StationAuthError(RuntimeError):
    """The station session could not be refreshed or re-established."""


def _response_object(response: httpx.Response) -> dict[str, Any] | None:
    try:
        payload = response.json()
    except (ValueError, RecursionError):
        return None
    return payload if isinstance(payload, dict) else None


class StationClient:
    """GoTrue + PostgREST client for the arrival-station account only."""

    def __init__(
        self,
        url: str,
        anon_key: str,
        *,
        http_client: httpx.Client | None = None,
        max_consecutive_auth_failures: int = DEFAULT_MAX_CONSECUTIVE_AUTH_FAILURES,
    ) -> None:
        self._url = url.rstrip("/")
        self._anon_key = anon_key
        self._http = http_client or httpx.Client(timeout=20.0)
        self._max_consecutive_auth_failures = max(1, max_consecutive_auth_failures)
        self._consecutive_auth_failures = 0
        self._clear_session()

    def _clear_session(self) -> None:
        self._access_token: str | None = None
        self._refresh_token: str | None = None
        self._user_id: str | None = None
        self._email: str | None = None
        self._password: str | None = None

    @property
    def user_id(self) -> str | None:
        return self._user_id

    @property
    def consecutive_auth_failures(self) -> int:
        return self._consecutive_auth_failures

    @property
    def auth_exhausted(self) -> bool:
        return self._consecutive_auth_failures >= self._max_consecutive_auth_failures or (
            self._consecutive_auth_failures > 0 and self._access_token is None
        )

    def sign_in(self, email: str, password: str) -> str:
        self._clear_session()
        user_id = self._authenticate(email, password)
        self._email = email
        self._password = password
        self._consecutive_auth_failures = 0
        return user_id

    def tap(self, chip_uid: str) -> dict[str, Any]:
        if not self._access_token or not self._email or not self._password:
            raise StationAuthError("Station is not signed in.")

        response = self._tap_request(chip_uid, self._access_token)
        if response.status_code == 401:
            log.warning("tap_unauthorized reauthenticating")
            self._authenticate(self._email, self._password)
            response = self._tap_request(chip_uid, self._access_token)

        if response.status_code == 401:
            self._fail_auth("Tap rejected after re-authenticating.")

        if response.status_code in (400, 403):
            self._fail_auth("Station access denied or NFC disabled.", discard=True)
        if not response.is_success:
            raise RuntimeError(f"Tap failed ({response.status_code}).")

        payload = _response_object(response)
        if payload is None:
            raise RuntimeError("Tap returned an unexpected payload.")
        self._consecutive_auth_failures = 0
        return payload

    def _fail_auth(self, detail: str, *, discard: bool = False) -> NoReturn:
        self._consecutive_auth_failures += 1
        if discard or self.auth_exhausted:
            self._clear_session()
        raise StationAuthError(detail) from None

    def _authenticate(self, email: str, password: str) -> str:
        response = None
        if self._refresh_token:
            response = self._token_request("refresh_token", {"refresh_token": self._refresh_token})
            if response.status_code in (400, 401, 403, 422):
                self._refresh_token = None
                response = None
        if response is None:
            response = self._token_request("password", {"email": email, "password": password})
        if not response.is_success:
            self._fail_auth(f"Station authentication failed ({response.status_code}).")

        payload = _response_object(response) or {}
        token = payload.get("access_token")
        refresh = payload.get("refresh_token")
        user = payload.get("user")
        user_id = user.get("id") if isinstance(user, dict) else None
        if (
            not isinstance(token, str)
            or not token.strip()
            or not isinstance(user_id, str)
            or not user_id.strip()
            or (refresh is not None and not isinstance(refresh, str))
            or (self._user_id is not None and user_id != self._user_id)
        ):
            self._fail_auth("Invalid station session or changed identity.", discard=True)

        # NULL checks the live role and flag before any rate-limit or attendance writes.
        probe = self._tap_request(None, token)
        if probe.status_code != 200 or _response_object(probe) != {"outcome": "unknown_card"}:
            self._fail_auth("Station role or NFC availability could not be verified.", discard=True)
        self._access_token = token
        self._refresh_token = refresh
        self._user_id = user_id
        return user_id

    def _token_request(self, grant_type: str, body: dict[str, str]) -> httpx.Response:
        try:
            return self._http.post(
                f"{self._url}/auth/v1/token",
                params={"grant_type": grant_type},
                headers={"apikey": self._anon_key},
                json=body,
                timeout=20.0,
            )
        except (httpx.HTTPError, ValueError):
            self._fail_auth("Could not reach the auth server.")

    def _tap_request(self, chip_uid: str | None, token: str) -> httpx.Response:
        try:
            return self._http.post(
                f"{self._url}/rest/v1/rpc/arrival_station_tap",
                headers={"apikey": self._anon_key, "Authorization": f"Bearer {token}"},
                json={"p_chip_uid": chip_uid},
                timeout=20.0,
            )
        except (httpx.HTTPError, ValueError):
            if chip_uid is None:
                self._fail_auth("Could not verify station access.", discard=True)
            raise RuntimeError("Could not reach the station endpoint.") from None
