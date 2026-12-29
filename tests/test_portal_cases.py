"""The monitor's half of the examples it shares with the browser extension."""
import json
import unittest
from pathlib import Path

from config import Config
from stages import stage_of
from tests.test_parsing import parse

CASES = json.loads((Path(__file__).parent / "portal_cases.json").read_text(encoding="utf-8"))


class SharedCaseTests(unittest.TestCase):
    def test_rows(self):
        for case in CASES["rows"]:
            rows = [
                [(label, cell) if label else cell for cell, label in zip(row["cells"], row["labels"])] for row in case["rows"]
            ]
            with self.subTest(rows=rows):
                found = [[item[name] for name in ("id", "title", "status", "revision", "submitted_at")] for item in parse(rows)]
                self.assertEqual(found, case["found"])

    def test_statuses(self):
        for status, stage, ended in CASES["statuses"]:
            with self.subTest(status=status):
                self.assertEqual((stage_of(status), Config.is_terminal_status(status)), (stage, ended))


if __name__ == "__main__":
    unittest.main()
