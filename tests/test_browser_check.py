"""A run is skipped only when the browser has just seen the very same statuses."""
import json
import re
import unittest
from pathlib import Path

from browser_check import digest, minutes_since_same_result, papers_text, site_of
from config import PlatformAccount

NOW = 1_800_000_000
URL = "https://mc.manuscriptcentral.com/tie-ieee"
SITE = "mc.manuscriptcentral.com/tie-ieee"
RECORDS = {
    "a": {"id": "26-TIE-0002", "status": "Under Review", "url": URL + "?PARAMS=xik_1"},
    "b": {"id": "26-TIE-0001", "status": "Major Revision (01-Nov-2026)", "url": URL},
    "c": {"id": "25-TIE-0001", "status": "Accept", "url": URL, "archived": True},
    "d": {"id": "TFS-2026-0001", "status": "Submitted", "url": "https://mc.manuscriptcentral.com/tfs-ieee"},
}


def account(url=URL, email="Me@Example.com"):
    return PlatformAccount(name="IEEE", email=email, password="x", url=url)


def note(age=30 * 60, every=2, records=RECORDS, email="me@example.com"):
    mark = [NOW - age, digest(papers_text(records, SITE))]
    return json.dumps({"every": every, "marks": {digest(f"{SITE}|{email}"): mark}})


class BrowserCheckTests(unittest.TestCase):
    def ask(self, text, accounts=None, records=RECORDS):
        return minutes_since_same_result([account()] if accounts is None else accounts, records, text, NOW)

    def test_a_fresh_look_with_the_same_result_is_enough(self):
        self.assertEqual(self.ask(note()), 30)
        self.assertEqual(self.ask(note(age=2 * 3600 + 600)), 130)
        self.assertEqual(self.ask(note(age=-60)), 0)

    def test_an_old_look_is_not(self):
        for text in (note(age=2 * 3600 + 1000), note(age=5 * 3600, every=24), note(age=-3600), note(every=0)):
            self.assertIsNone(self.ask(text))

    def test_anything_new_or_different_needs_a_run(self):
        changed = {**RECORDS, "a": {**RECORDS["a"], "status": "Awaiting EIC Decision"}}
        added = {**RECORDS, "e": {"id": "26-TIE-0003", "status": "Submitted", "url": URL}}
        ended = {**RECORDS, "a": {**RECORDS["a"], "status": "Accept", "archived": True}}
        for records in (changed, added, ended, {}):
            self.assertIsNone(self.ask(note(records=records)))

    def test_every_account_must_have_been_checked(self):
        other = account(url="https://mc.manuscriptcentral.com/tfs-ieee")
        self.assertIsNone(self.ask(note(), [account(), other]))
        self.assertIsNone(self.ask(note(), [account(email="else@example.com")]))
        self.assertIsNone(self.ask(note(), []))

    def test_a_missing_or_broken_note_is_ignored(self):
        for text in (None, "", "{}", "[]", "null", "x", '{"every":2,"marks":[]}', '{"every":2,"marks":{}}', '{"every":"a","marks":{}}'):
            self.assertIsNone(self.ask(text))
        self.assertIsNone(self.ask(json.dumps({"every": 2, "marks": {digest(f"{SITE}|me@example.com"): None}})))

    def test_both_sides_build_the_same_text(self):
        # logins.test.js expects these very values.
        self.assertEqual(site_of(URL + "?PARAMS=xik_1"), SITE)
        self.assertEqual(papers_text(RECORDS, SITE), "26-tie-0001|Major Revision (01-Nov-2026)\n26-tie-0002|Under Review")
        self.assertEqual(digest(papers_text(RECORDS, SITE)), "074aa9757c46296d")

    def test_the_workflow_passes_the_note_on(self):
        root = Path(__file__).resolve().parents[1]
        name = re.search(r'NAME = "(\w+)"', (root / "browser-extension/src/handover.js").read_text(encoding="utf-8")).group(1)
        self.assertIn(f"{name}: ${{{{ vars.{name} }}}}", (root / ".github/workflows/monitor.yml").read_text(encoding="utf-8"))
        self.assertIn(f'os.getenv("{name}")', (root / "monitor.py").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
