from pathlib import Path
import runpy
import unittest


ROOT = Path(__file__).resolve().parents[2]
check = runpy.run_path(str(ROOT / "scripts/check-flags.py"))
issues = check["issues"]


class FeatureFlagTests(unittest.TestCase):
    def test_real_declarations_agree_on_shared_flags(self):
        clients = check["client_keys"](ROOT)
        self.assertIn("parent_portal", clients["web"])
        self.assertEqual(list(issues([key + "|f" for key in clients["web"]], clients)), [])

    def test_all_flags_start_disabled_except_the_historical_test_switch(self):
        clients = {"iOS": ["test_mode"], "Android": ["test_mode"], "web": ["test_mode", "awards"]}
        for value in ["t", "f"]:
            self.assertEqual(list(issues(["test_mode|" + value, "awards|f"], clients)), [])
        self.assertEqual(list(issues(["test_mode|t", "awards|t"], clients)), ["awards must ship disabled."])

    def test_empty_malformed_unrecognized_and_missing_keys_are_caught(self):
        for rows, keys in [
            ([], []), (["missing"], []), (["roll|f"], []), (["roll|f"], ["other"]),
            (["roll|f"], ["roll", "roll"]), (["roll|f", "roll|f"], ["roll"]),
        ]:
            with self.subTest(rows=rows, keys=keys):
                self.assertTrue(list(issues(rows, {"web": keys})))
