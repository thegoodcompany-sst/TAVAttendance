from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

_STATION_ROOT = Path(__file__).resolve().parents[1]
if str(_STATION_ROOT) not in sys.path:
    sys.path.insert(0, str(_STATION_ROOT))

from tava_station.chip_uid import normalize_chip_uid
from tava_station.cues import cue_for_payload
from tava_station.nfc_reader import iter_chip_uids


class ChipUidTests(unittest.TestCase):
    def test_colon_and_spaces(self) -> None:
        self.assertEqual(normalize_chip_uid("04:a1:b2:c3"), "04A1B2C3")
        self.assertEqual(normalize_chip_uid(" 04a1b2c3d4e5f6 "), "04A1B2C3D4E5F6")

    def test_bytes(self) -> None:
        self.assertEqual(normalize_chip_uid(bytes.fromhex("04a1b2c3")), "04A1B2C3")
        self.assertEqual(normalize_chip_uid(bytearray([255] * 10)), "FF" * 10)
        self.assertIsNone(normalize_chip_uid(bytes(3)))
        self.assertIsNone(normalize_chip_uid(bytes(11)))

    def test_rejects_garbage(self) -> None:
        self.assertIsNone(normalize_chip_uid("zzzz"))
        self.assertIsNone(normalize_chip_uid("ABC"))
        self.assertIsNone(normalize_chip_uid(""))
        self.assertIsNone(normalize_chip_uid(None))


class ReaderTests(unittest.TestCase):
    def test_releases_reader_before_tap_and_debounces_held_card(self) -> None:
        reader = Mock()
        connection = reader.createConnection.return_value
        connection.transmit.return_value = ([4, 0, 0, 0], 0x90, 0x00)
        modules = {
            "smartcard.System": Mock(readers=Mock(return_value=[reader])),
            "smartcard.Exceptions": Mock(NoCardException=OSError, CardConnectionException=OSError),
        }
        clock = Mock()
        clock.monotonic.side_effect = [10, 10.25, 12]
        with patch.dict(sys.modules, modules), patch("tava_station.nfc_reader.time", clock):
            cards = iter_chip_uids()
            self.assertEqual(next(cards), "04000000")
            connection.disconnect.assert_called_once()
            self.assertEqual(next(cards), "04000000")
            self.assertEqual(connection.disconnect.call_count, 3)
            self.assertEqual(clock.sleep.call_args_list, [call(0.25), call(0.25)])


class CueTests(unittest.TestCase):
    def test_on_time_and_unknown(self) -> None:
        ok = cue_for_payload({"outcome": "on_time", "full_name": "Alex Tan"})
        self.assertEqual(ok.tone, "ok")
        self.assertEqual(ok.detail, "Alex Tan")
        unknown = cue_for_payload({"outcome": "unknown_card", "chip_uid": "FFFFFFFF"})
        self.assertEqual(unknown.tone, "fail")
        self.assertEqual(unknown.detail, "FFFFFFFF")

    def test_fail_closed_default(self) -> None:
        cue = cue_for_payload({"outcome": "surprise"})
        self.assertEqual(cue.tone, "fail")


if __name__ == "__main__":
    unittest.main()
