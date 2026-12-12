from __future__ import annotations

import base64
import json
import math
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True)
class StationConfig:
    supabase_url: str
    supabase_anon_key: str = field(repr=False)
    station_email: str
    station_password: str = field(repr=False)
    http_host: str = "127.0.0.1"
    http_port: int = 8765
    debounce_seconds: float = 2.0


def _decode_segment(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def is_public_key(key: object) -> bool:
    """Catch configuration mistakes only. Supabase authenticates the key."""
    if not isinstance(key, str):
        return False
    if re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]{20,}", key):
        return True
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}", key):
        return False
    header, payload, _ = key.split(".")
    try:
        metadata = json.loads(_decode_segment(header).decode("utf-8"))
        claims = json.loads(_decode_segment(payload).decode("utf-8"))
    except (ValueError, RecursionError):
        return False
    return (
        isinstance(metadata, dict)
        and metadata.get("alg") == "HS256"
        and isinstance(claims, dict)
        and claims.get("role") == "anon"
        and "sub" not in claims
    )


def _is_project_url(value: object) -> bool:
    if not isinstance(value, str) or re.search(r"[\s\x00-\x1f\\@?#]", value):
        return False
    try:
        url = urlsplit(value)
        return (
            bool(url.hostname)
            and url.port != 0
            and not url.netloc.endswith(":")
            and url.path in ("", "/")
            and (
                url.scheme == "https"
                or (
                    url.scheme == "http"
                    and re.fullmatch(
                        r"(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?", url.netloc.lower()
                    ) is not None
                )
            )
        )
    except ValueError:
        return False


def load_config(path: str | os.PathLike[str] | None = None) -> StationConfig:
    import tomllib

    env_path = os.environ.get("TAVA_STATION_CONFIG")
    config_path = Path(path or env_path or "station/config.toml")
    if not config_path.is_file():
        raise FileNotFoundError(
            f"Station config not found at {config_path}. "
            "Copy station/config.example.toml to station/config.toml."
        )
    with config_path.open("rb") as handle:
        try:
            data = tomllib.load(handle)
        except ValueError:
            raise ValueError("Invalid station configuration TOML.") from None

    if not _is_project_url(data.get("supabase_url")):
        raise ValueError("supabase_url must be an HTTPS project URL (HTTP allowed on loopback).")
    if not is_public_key(data.get("supabase_anon_key")):
        raise ValueError("supabase_anon_key must be a publishable key or legacy anon JWT.")

    port = data.get("http_port", 8765)
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("http_port must be an integer between 1 and 65535.")
    debounce = data.get("debounce_seconds", 2.0)
    if type(debounce) not in (float, int) or not 0 < debounce < math.inf:
        raise ValueError("debounce_seconds must be a positive finite number.")

    station_password = str(
        data.get("station_password") or os.environ.get("TAVA_STATION_PASSWORD") or ""
    )
    if not station_password:
        raise ValueError(
            "station_password is empty. Set it in config.toml or TAVA_STATION_PASSWORD."
        )

    return StationConfig(
        supabase_url=data["supabase_url"].rstrip("/"),
        supabase_anon_key=data["supabase_anon_key"],
        station_email=str(data["station_email"]),
        station_password=station_password,
        http_host=str(data.get("http_host") or "127.0.0.1"),
        http_port=port,
        debounce_seconds=float(debounce),
    )
