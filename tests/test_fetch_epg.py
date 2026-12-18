"""Unittests voor de pure helpers in fetch_epg.py (geen netwerk nodig)."""
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fetch_epg import match_channel, parse_ts


class TestParseTs(unittest.TestCase):
    def test_met_positieve_offset(self):
        self.assertEqual(
            parse_ts("20261121173000 +0100"),
            datetime(2026, 11, 21, 16, 30, tzinfo=timezone.utc),
        )

    def test_met_negatieve_offset(self):
        self.assertEqual(
            parse_ts("20261121173000 -0500"),
            datetime(2026, 11, 21, 22, 30, tzinfo=timezone.utc),
        )

    def test_zonder_offset_is_utc(self):
        self.assertEqual(
            parse_ts("20261121173000"),
            datetime(2026, 11, 21, 17, 30, tzinfo=timezone.utc),
        )

    def test_ongeldig_geeft_none(self):
        self.assertIsNone(parse_ts("geen tijdstip"))
        self.assertIsNone(parse_ts(""))
        self.assertIsNone(parse_ts(None))


class TestMatchChannel(unittest.TestCase):
    def test_exact_id_wint(self):
        self.assertEqual(match_channel("vtm2.be", "VTM"), "vtm2")
        self.assertEqual(match_channel("een.be", "Iets anders"), "vrt1")

    def test_keyword_match(self):
        self.assertEqual(match_channel("vtm-hd", "VTM HD"), "vtm")
        self.assertEqual(match_channel("play-reality", "Play Reality"), "playreality")

    def test_exclude_guard_vtm_vs_vtm2(self):
        # "vtm" is een keyword van VTM, maar de exclude-guard moet
        # voorkomen dat VTM 2 als VTM wordt gekoppeld.
        self.assertEqual(match_channel("vtm2-hd", "VTM 2 HD"), "vtm2")

    def test_onbekend_geeft_none(self):
        self.assertIsNone(match_channel("onbekend.be", "Onbekende Zender"))


if __name__ == "__main__":
    unittest.main()
