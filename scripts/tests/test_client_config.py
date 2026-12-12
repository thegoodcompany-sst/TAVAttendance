"""Check release inputs using only synthetic files and an isolated environment."""

import base64
import json
from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "check-client-config.py"
KEY = "SUPABASE_ANON_KEY"
MARKER = "private-marker" * 2
PUBLIC = "sb_publishable_" + MARKER
SECRET = "sb_secret_" + MARKER


def jwt(role):
    def encode(data):
        return base64.urlsafe_b64encode(data).decode().rstrip("=")

    return ".".join((encode(b'{"alg":"HS256"}'), encode(json.dumps({"role": role}).encode()), encode(bytes(32))))


class ClientConfigTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / MARKER

    def check(self, source, valid, env=None):
        result = subprocess.run(
            [sys.executable, "-B", SCRIPT, source, self.path],
            env={KEY: env} if env else {}, capture_output=True, text=True,
        )
        output = result.stdout + result.stderr
        for value in (MARKER, jwt("anon"), jwt("service_role"), "Traceback"):
            self.assertNotIn(value, output)
        self.assertEqual(result.returncode, 0 if valid else 1, output)

    def test_android_gradle_precedence(self):
        self.check("--android", True, PUBLIC)
        self.check("--android", False, SECRET)
        self.check("--android", False)
        self.path.write_text(f"# {KEY}={SECRET}\nKEY_ALIAS={MARKER}\n")
        self.check("--android", True, jwt("anon"))
        self.path.write_text(f"{KEY}={PUBLIC}\n")
        self.check("--android", True, SECRET)
        for value in ("", SECRET, jwt("service_role"), "ci-placeholder-anon-key"):
            self.path.write_text(f"{KEY}={value}\n")
            self.check("--android", False, PUBLIC)

    def test_android_ambiguous_or_escaped_properties_fail_closed(self):
        for line in (f"{KEY}={PUBLIC}\n{KEY}={SECRET}", f"{KEY}:{SECRET}",
                     f"\\u0053{KEY[1:]}={SECRET}", "KEY_ALIAS=abc\\\n" + KEY + "=" + PUBLIC):
            self.path.write_text(line)
            self.check("--android", False, PUBLIC)

    def test_xcconfig_requires_a_single_literal_key(self):
        self.check("--ios", False, PUBLIC)
        self.path.write_text(f"SUPABASE_PROJECT_URL = https:/$()/custom.invalid\n{KEY} = {jwt('anon')} // key")
        self.check("--ios", True)
        for value in (SECRET, jwt("service_role"), "$(OTHER)", f'{PUBLIC}\n#include "other"',
                      f"{PUBLIC}\n{KEY}[sdk=iphoneos*] = {SECRET}"):
            self.path.write_text(f"{KEY} = {value}")
            self.check("--ios", False, PUBLIC)

    def test_built_plist_checks_the_resolved_value(self):
        for fmt in (plistlib.FMT_XML, plistlib.FMT_BINARY):
            for value in (PUBLIC, SECRET, jwt("service_role"), f"$({KEY})"):
                self.path.write_bytes(plistlib.dumps({KEY: value}, fmt=fmt))
                self.check("--plist", value == PUBLIC, PUBLIC)
        for invalid in (MARKER, f'<?xml version="1.0" encoding="{MARKER}"?><plist/>'):
            self.path.write_text(invalid)
            self.check("--plist", False)
