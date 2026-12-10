from __future__ import annotations

import logging
from typing import Any

import httpx

log = logging.getLogger("tava.station.auth")

DEFAULT_MAX_CONSECUTIVE_AUTH_FAILURES = 3


class StationAuthError(RuntimeError):
    """The station session could not be refreshed or re-established."""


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
        self._access_token: str | None = None
        self._refresh_token: str | None = None
        self._user_id: str | None = None
        self._email: str | None = None
        self._password: str | None = None
        self._max_consecutive_auth_failures = max(1, max_consecutive_auth_failures)
        self._consecutive_auth_failures = 0

    @property
    def user_id(self) -> str | None:
        return self._user_id

    @property
    def consecutive_auth_failures(self) -> int:
        return self._consecutive_auth_failures

    @property
    def auth_exhausted(self) -> bool:
        """True once auth has failed too often in a row for the station to keep going."""
        return self._consecutive_auth_failures >= self._max_consecutive_auth_failures

    def sign_in(self, email: str, password: str) -> str:
        self._email = email
        self._password = password
        payload = self._token_request(
            grant_type="password",
            body={"email": email, "password": password},
        )
        self._store_session(payload)
        return self._user_id or ""

    def tap(self, chip_uid: str) -> dict[str, Any]:
        if not self._access_token:
            raise StationAuthError("Station is not signed in.")

        response = self._tap_request(chip_uid)
        if response.status_code == 401:
            log.warning("tap_unauthorized reauthenticating")
            self._reauth()
            response = self._tap_request(chip_uid)

        if response.status_code == 401:
            self._consecutive_auth_failures += 1
            raise StationAuthError(
                f"Tap rejected as unauthorized after re-authenticating "
                f"({self._consecutive_auth_failures} in a row)."
            )

        if response.status_code >= 400:
            detail = response.text
            raise RuntimeError(f"Tap failed ({response.status_code}): {detail}")

        payload = response.json()
        if not isinstance(payload, dict):
            raise RuntimeError("Tap returned an unexpected payload.")
        self._consecutive_auth_failures = 0
        return payload

    def _reauth(self) -> None:
        """Recover the session once: by refresh token, then by password."""
        if self._refresh_token:
            try:
                self._store_session(
                    self._token_request(
                        grant_type="refresh_token",
                        body={"refresh_token": self._refresh_token},
                    )
                )
                log.info("session_refreshed")
                return
            except httpx.HTTPStatusError as error:
                log.warning("refresh_token_rejected status=%s", error.response.status_code)
                self._refresh_token = None
            except httpx.HTTPError as error:
                self._fail_auth(f"Could not reach the auth server to refresh: {error}")

        if self._email and self._password:
            try:
                self._store_session(
                    self._token_request(
                        grant_type="password",
                        body={"email": self._email, "password": self._password},
                    )
                )
            except httpx.HTTPError as error:
                self._fail_auth(f"Could not sign the station in again: {error}")
            log.info("session_signed_in_again")
            return

        self._fail_auth("Station session expired and no credentials are stored.")

    def _fail_auth(self, detail: str) -> None:
        self._consecutive_auth_failures += 1
        raise StationAuthError(f"{detail} ({self._consecutive_auth_failures} in a row)")

    def _store_session(self, payload: dict[str, Any]) -> None:
        self._access_token = payload["access_token"]
        refresh_token = payload.get("refresh_token")
        if refresh_token:
            self._refresh_token = refresh_token
        user_id = (payload.get("user") or {}).get("id")
        if user_id:
            self._user_id = user_id

    def _token_request(self, *, grant_type: str, body: dict[str, Any]) -> dict[str, Any]:
        response = self._http.post(
            f"{self._url}/auth/v1/token",
            params={"grant_type": grant_type},
            headers={
                "apikey": self._anon_key,
                "Content-Type": "application/json",
            },
            json=body,
            timeout=20.0,
        )
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise StationAuthError("Auth returned an unexpected payload.")
        return payload

    def _tap_request(self, chip_uid: str) -> httpx.Response:
        return self._http.post(
            f"{self._url}/rest/v1/rpc/arrival_station_tap",
            headers={
                "apikey": self._anon_key,
                "Authorization": f"Bearer {self._access_token}",
                "Content-Type": "application/json",
            },
            json={"p_chip_uid": chip_uid},
            timeout=20.0,
        )
