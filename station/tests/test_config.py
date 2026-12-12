from __future__ import annotations

import base64
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_STATION_ROOT = Path(__file__).resolve().parents[1]
if str(_STATION_ROOT) not in sys.path:
    sys.path.insert(0, str(_STATION_ROOT))

from tava_station.config import load_config

_PUBLIC_KEY = "sb_publishable_" + "test-123_ab" * 3


def _jwt(claims: object, algorithm: str = "HS256") -> str:
    def encode(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).decode().rstrip("=")

    return ".".join((
        encode(json.dumps({"alg": algorithm}).encode()),
        encode(json.dumps(claims).encode()),
        encode(bytes(32)),
    ))


class ConfigTests(unittest.TestCase):
    def load(self, **overrides):
        values = {
            "supabase_url": "https://project.example.invalid/",
            "supabase_anon_key": _PUBLIC_KEY,
            "station_email": "station@example.invalid",
            "station_password": "",
            **overrides,
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            path.write_text("\n".join(
                f"{k} = {repr(v) if isinstance(v, float) else json.dumps(v)}"
                for k, v in values.items()
            ))
            with patch.dict(os.environ, {"TAVA_STATION_PASSWORD": "synthetic-password"}):
                return load_config(path)

    def test_public_keys_and_defaults(self):
        for key in (_PUBLIC_KEY, _jwt({"role": "anon"})):
            config = self.load(supabase_anon_key=key)
            self.assertEqual(config.supabase_anon_key, key)
            self.assertEqual(config.supabase_url, "https://project.example.invalid")
            self.assertEqual(config.station_password, "synthetic-password")
            self.assertNotIn(key, repr(config))
            self.assertNotIn(config.station_password, repr(config))
            self.assertEqual((config.http_port, config.debounce_seconds), (8765, 2.0))

    def test_rejects_privileged_and_malformed_keys_without_echoing(self):
        anon = _jwt({"role": "anon"})
        for key in (
            "sb_secret_" + "private" * 5, "sb_publishable_", "sb_publishable_short",
            _PUBLIC_KEY + "\n", "not-a-key", _jwt({"role": "service_role"}),
            _jwt({"role": "authenticated"}), _jwt({"role": "admin"}),
            _jwt({"role": "anon", "sub": "synthetic-user"}), _jwt([]),
            _jwt({"role": "anon"}, "none"), anon[:-1], "bad." + anon.split(".", 1)[1],
            anon.split(".")[0] + ".x." + anon.split(".")[2],
        ):
            with self.assertRaisesRegex(ValueError, "supabase_anon_key") as error:
                self.load(supabase_anon_key=key)
            self.assertNotIn(key, str(error.exception))

    def test_http_only_on_loopback(self):
        for host in ("localhost", "127.0.0.1", "[::1]"):
            url = f"http://{host}:54321"
            self.assertEqual(self.load(supabase_url=url).supabase_url, url)
        for url in (
            "http://example.invalid", "http://localhost.example.invalid", "http://[::1]other",
            "http://localhost@other.invalid", "https://user:secret@example.invalid",
            "https://", "https://example.invalid?secret", "https://example.invalid#secret",
            "https://example.invalid:65536", "https://[invalid",
        ):
            with self.assertRaisesRegex(ValueError, "supabase_url") as error:
                self.load(supabase_url=url)
            self.assertNotIn(url, str(error.exception))

    def test_port_and_debounce(self):
        config = self.load(http_port=65535, debounce_seconds=0.5)
        self.assertEqual((config.http_port, config.debounce_seconds), (65535, 0.5))
        for port in (0, -1, 65536, True, 1.5):
            with self.assertRaisesRegex(ValueError, "http_port"):
                self.load(http_port=port)
        for seconds in (0, -1, True, "nan", float("inf"), float("nan")):
            with self.assertRaisesRegex(ValueError, "debounce_seconds"):
                self.load(debounce_seconds=seconds)
