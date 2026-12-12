import os
from pathlib import Path
import re
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[2]
NOTICE = "docs/pdpa/DATA_PROTECTION_NOTICE.md"
PACK = "docs/pdpa/CONSENT_PACK.md"
VERSION = re.compile(r"\bv(\d+(?:\.\d+)+)\b")


def notice_version(notice):
    match = VERSION.search(notice)
    if not match:
        raise ValueError("Full notice must identify its version")
    return match.group(1)


def compare_notices(previous, current):
    def number(text):
        parts = list(map(int, notice_version(text).split(".")))
        while parts and parts[-1] == 0:
            parts.pop()
        return parts

    if previous != current and number(current) <= number(previous):
        raise ValueError("Increase the notice version when changing the full text")


class NoticeTests(unittest.TestCase):
    def test_full_notice_replay_and_demo_versions_agree(self):
        notice = (ROOT / NOTICE).read_text()
        expected = notice_version(notice)
        pack = (ROOT / PACK).read_text()
        self.assertEqual(VERSION.findall(pack), [expected, expected])
        self.assertEqual(set(VERSION.findall(notice)), {expected})
        if "DRAFT" not in notice:
            for text in (notice, pack):
                self.assertNotRegex(text, r"(?i)to be completed|placeholder|Data Protection Officer:\*\*\s*___")
        for path, pattern in [
            ("supabase/tests/notice_contract_test.sql", r"expected_version\s+CONSTANT TEXT\s*:=\s*'([^']+)'"),
            ("iOS/TAVAttendance/Demo/DemoSeed.swift", r'docType:\s*"data_protection_notice",\s*version:\s*"([^"]+)"'),
            ("iOS/TAVAttendance/Demo/DemoSeed.swift", r'noticeVersion:\s*"([^"]+)"'),
            ("web/lib/demo/seed.ts", r"""doc_type:\s*['"]data_protection_notice['"],\s*version:\s*['"]([^'"]+)['"]"""),
            ("web/lib/demo/seed.ts", r"""notice_version:\s*['"]([^'"]+)['"]"""),
            ("web/lib/demo/emulator.ts", r"""notice_version:\s*['"]([^'"]+)['"]"""),
        ]:
            with self.subTest(path=path, field=pattern.split(":")[0]):
                versions = re.findall(pattern, (ROOT / path).read_text())
                self.assertEqual(set(versions), {expected})

    def test_changed_notice_has_new_version(self):
        base = os.environ.get("BASE_SHA")
        if not base or base == "0" * 40:
            self.skipTest("No comparison commit")
        self.assertRegex(base, r"^[a-f0-9]{40}$")
        previous = subprocess.check_output(
            ["git", "show", f"{base}:{NOTICE}"], cwd=ROOT, text=True
        )
        compare_notices(previous, (ROOT / NOTICE).read_text())

    def test_notice_versions_are_ordered_numerically(self):
        compare_notices("v1.9", "v1.10")
        compare_notices("v1.9", "v1.9")
        for changed in ["v1.9 changed", "v1.9.0", "v1.8", "no version"]:
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                compare_notices("v1.9", changed)

    def test_clients_select_latest_current_notice(self):
        for path, descending in [
            ("iOS/TAVAttendance/Services/AttendanceService+PrivacyAdmin.swift", "ascending:false"),
            ("Android/app/src/main/java/com/example/tavattendance/data/service/PrivacyAdminDataSource.kt", "Order.DESCENDING"),
            ("web/lib/queries/pdpa.ts", "{ascending:false}"),
        ]:
            with self.subTest(path=path):
                source = re.sub(r"//.*", "", (ROOT / path).read_text())
                source = re.sub(r"\s+", "", source).replace("'", '"').replace("value:", "")
                query = re.search(r'from\("policy_documents"\)(.*?)limit\(1\)', source)
                self.assertIsNotNone(query)
                self.assertIn('eq("doc_type","data_protection_notice")', query[1])
                self.assertIn('eq("is_current",true)', query[1])
                self.assertIn(f'order("published_at",{descending})', query[1])
