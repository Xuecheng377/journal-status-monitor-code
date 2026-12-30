"""Storage behaviour: change detection, retry-safety and record identity."""
import json
import os
import tempfile
import unittest
import unittest.mock
from datetime import datetime, timedelta, timezone

from clock import STAMP
from config import Config
from storage import ManuscriptStorage


def manuscript(title="A study of testable things", status="Under Review", manuscript_id="26-TIE-0001", source="IEEE"):
    return {
        "id": manuscript_id,
        "title": title,
        "status": status,
        "source": source,
        "url": "https://mc.manuscriptcentral.com/journal",
    }


class BaselineProblemTests(unittest.TestCase):
    """REQUIRE_BASELINE hinges on telling "no records yet" from "state lost"."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(setattr, Config, "REQUIRE_BASELINE", Config.REQUIRE_BASELINE)
        self.path = os.path.join(self._tmp.name, "data", "manuscripts.json")
        self.storage = ManuscriptStorage(self.path)

    def test_missing_file_is_reported(self):
        self.assertIn("does not exist", self.storage.baseline_problem())

    def test_corrupt_file_is_reported(self):
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write("{not json")
        self.assertIn("unreadable", self.storage.baseline_problem())

    def test_valid_file_has_no_problem(self):
        with open(self.path, "w", encoding="utf-8") as handle:
            json.dump({"k": {}}, handle)
        self.assertEqual(self.storage.baseline_problem(), "")

    def test_empty_object_is_a_valid_baseline(self):
        # A first run legitimately stores {} once everything is pruned; that must
        # not be confused with a missing file.
        with open(self.path, "w", encoding="utf-8") as handle:
            json.dump({}, handle)
        self.assertEqual(self.storage.baseline_problem(), "")


class StorageChangeTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_file = os.path.join(self._tmp.name, "data", "manuscripts.json")
        self.storage = ManuscriptStorage(self.data_file)

    def _write(self, records):
        os.makedirs(os.path.dirname(self.data_file), exist_ok=True)
        with open(self.data_file, "w", encoding="utf-8") as handle:
            json.dump(records, handle)

    def _read(self):
        with open(self.data_file, "r", encoding="utf-8") as handle:
            return json.load(handle)

    def test_first_seen_queues_one_notification_and_persists(self):
        result = self.storage.plan([manuscript()])
        self.assertEqual(len(result.changes), 1)
        self.assertTrue(result.meaningful)
        self.storage.apply(result)
        stored = self._read()
        self.assertEqual(len(stored), 1)
        record = next(iter(stored.values()))
        self.assertEqual(record["status"], "Under Review")

    def test_conditional_accept_keeps_being_monitored_until_the_real_accept(self):
        steps = [
            ("Under Review", 1, False),
            ("Accept with Minor Revisions", 1, False),
            ("Under Review", 1, False),
            ("Accept (02-Jan-2026)", 1, True),
        ]
        for status, expected_changes, expected_archived in steps:
            with self.subTest(status=status):
                result = self.storage.plan([manuscript(status=status)])
                self.storage.apply(result)
                self.assertEqual(len(result.changes), expected_changes)
                record = next(iter(self._read().values()))
                self.assertEqual(record["status"], status)
                self.assertEqual(bool(record.get("archived")), expected_archived)

    def test_timeline_records_every_change_once(self):
        for status in ("Submitted", "Under Review", "Under Review", "Major Revision", "Accept (02-Jan-2026)", "Accept"):
            self.storage.apply(self.storage.plan([manuscript(status=status)]))
        record = next(iter(self._read().values()))
        self.assertEqual(
            [(item["status"], item["stage"], item.get("start", False)) for item in record["history"]],
            [
                ("Submitted", "submitted", True),
                ("Under Review", "review", False),
                ("Major Revision", "revision", False),
                ("Accept (02-Jan-2026)", "accepted", False),
            ],
        )
        self.assertEqual(record["stage"], "accepted")
        for item in record["history"]:
            self.assertTrue(item["at"].endswith("+00:00"), item["at"])

    def test_records_from_before_the_timeline_are_filled_in_once_without_a_mail(self):
        def old(status, **extra):
            return {**manuscript(status=status), "first_seen": "2026-05-26 12:55:25", "last_checked": "2026-12-01 08:00:00", **extra}

        self._write(
            {
                "IEEE:id:26-tie-0001": old("Under Review"),
                "IEEE:id:26-tie-0002": old(
                    "Accept", id="26-TIE-0002", title="Another study of things", archived=True, archived_at="2026-06-01 00:00:00"
                ),
            }
        )
        first = self.storage.plan([manuscript()])
        self.assertEqual(first.changes, [])
        self.assertTrue(first.meaningful)
        self.storage.apply(first)
        stored = self._read()
        self.assertEqual({key: record["stage"] for key, record in stored.items()},
                         {"IEEE:id:26-tie-0001": "review", "IEEE:id:26-tie-0002": "accepted"})
        self.assertTrue(all(len(record["history"]) == 1 for record in stored.values()))
        # Nothing new next time, so no empty commit either.
        self.assertFalse(self.storage.plan([manuscript()]).meaningful)

    def test_first_change_after_the_upgrade_keeps_the_previous_status(self):
        self._write({"IEEE:id:26-tie-0001": {**manuscript(), "first_seen": "2026-05-26 12:55:25", "last_checked": "2026-12-01 08:00:00"}})
        self.storage.apply(self.storage.plan([manuscript(status="Major Revision")]))
        history = next(iter(self._read().values()))["history"]
        self.assertEqual([item["status"] for item in history], ["Under Review", "Major Revision"])

    def test_stored_times_are_utc_whatever_the_computer_is_set_to(self):
        self.storage.apply(self.storage.plan([manuscript()]))
        record = next(iter(self._read().values()))
        checked = datetime.strptime(record["last_checked"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        self.assertLess(abs(datetime.now(timezone.utc) - checked), timedelta(minutes=1))
        # The timeline says the same moment, with its offset.
        self.assertEqual(datetime.fromisoformat(record["history"][0]["at"]), checked)

    def test_a_parse_miss_adds_nothing_to_the_timeline(self):
        self.storage.apply(self.storage.plan([manuscript()]))
        self.storage.apply(self.storage.plan([manuscript(status="Unknown")]))
        self.assertEqual(len(next(iter(self._read().values()))["history"]), 1)

    def test_submission_date_survives_a_page_that_does_not_show_it(self):
        self.storage.apply(self.storage.plan([{**manuscript(), "submitted_at": "2026-10-02"}]))
        self.storage.apply(self.storage.plan([manuscript(status="Major Revision")]))
        self.assertEqual(next(iter(self._read().values()))["submitted_at"], "2026-10-02")

    def test_submitted_revision_is_a_change_of_the_same_manuscript(self):
        from tests.test_parsing import parse

        title = "A Study of Testable Things under Changing Conditions"
        original = ["26-TIE-0001", title, "Major Revision (01-Nov-2026)", "02-Oct-2026"]
        revision = ["26-TIE-0001.R1", title, "Under Review", "20-Nov-2026"]
        self.storage.apply(self.storage.plan(parse([original])))
        result = self.storage.plan(parse([original, revision]))
        self.storage.apply(result)
        # One status change, not a "new manuscript", and still one record.
        self.assertEqual(
            [(item["old_status"], item["new_status"], item["is_new"]) for item in result.changes],
            [("Major Revision (01-Nov-2026)", "Under Review", False)],
        )
        self.assertEqual(len(self._read()), 1)

    def test_plan_does_not_write_so_a_failed_email_can_be_retried(self):
        first = self.storage.plan([manuscript()])
        # The email failed, so nothing was applied. The next run must see the
        # exact same change instead of silently losing it.
        second = self.storage.plan([manuscript()])
        self.assertEqual(len(first.changes), 1)
        self.assertEqual(len(second.changes), 1)
        self.assertFalse(os.path.exists(self.data_file))

    def test_retry_after_applying_old_status_still_reports_change(self):
        self.storage.apply(self.storage.plan([manuscript(status="Under Review")]))
        changed = self.storage.plan([manuscript(status="Decision in Process")])
        self.assertEqual(len(changed.changes), 1)
        self.storage.apply(changed)
        self.assertEqual(next(iter(self._read().values()))["status"], "Decision in Process")
        again = self.storage.plan([manuscript(status="Decision in Process")])
        self.assertEqual(again.changes, [])
        self.assertFalse(again.meaningful, "an idle refresh must not create a commit")

    def test_unknown_status_keeps_previous_status_and_is_not_a_change(self):
        self.storage.apply(self.storage.plan([manuscript(status="Under Review")]))
        result = self.storage.plan([manuscript(status="Unknown")])
        self.assertEqual(result.changes, [])
        self.assertEqual(len(result.stale), 1)
        self.storage.apply(result)
        record = next(iter(self._read().values()))
        self.assertEqual(record["status"], "Under Review")
        self.assertTrue(record["stale"])

    def test_terminal_status_archives_and_stays_archived(self):
        self.storage.apply(self.storage.plan([manuscript(status="Under Review")]))
        accepted = self.storage.plan([manuscript(status="Accept (02-Jan-2026)")])
        self.assertEqual(len(accepted.changes), 1)
        self.storage.apply(accepted)
        record = next(iter(self._read().values()))
        self.assertTrue(record["archived"])

        back = self.storage.plan([manuscript(status="Under Review")])
        self.assertEqual(back.changes, [])
        self.storage.apply(back)
        record = next(iter(self._read().values()))
        self.assertTrue(record["archived"])
        self.assertEqual(record["last_seen_status"], "Under Review")

    def test_unarchive_restores_monitoring(self):
        self.storage.apply(self.storage.plan([manuscript(status="Accept")]))
        self.assertEqual(self.storage.unarchive("26-TIE-0001"), 1)
        record = next(iter(self._read().values()))
        self.assertFalse(record.get("archived"))
        self.assertEqual(self.storage.unarchive("26-TIE-0001"), 0)

    def test_unarchived_record_is_not_archived_again(self):
        self.storage.apply(self.storage.plan([manuscript(status="Under Review")]))
        self.storage.apply(self.storage.plan([manuscript(status="Accept")]))
        self.assertTrue(next(iter(self._read().values()))["archived"])
        self.storage.unarchive("26-TIE-0001")
        result = self.storage.plan([manuscript(status="Accept")])
        self.storage.apply(result)
        record = next(iter(self._read().values()))
        self.assertFalse(record.get("archived"))
        self.assertTrue(record.get("archive_suppressed"))

    def test_resubmission_status_archives_per_owner_rule(self):
        self.storage.apply(self.storage.plan([manuscript(status="Under Review")]))
        self.storage.apply(self.storage.plan([manuscript(status="Reject with Possibility for Resubmission")]))
        record = next(iter(self._read().values()))
        self.assertTrue(record.get("archived"))

    def test_record_is_keyed_by_id_so_a_title_edit_does_not_duplicate_it(self):
        self.storage.apply(self.storage.plan([manuscript(title="Original title of the paper")]))
        renamed = self.storage.plan([manuscript(title="Original title of the paper (Revised)")])
        self.assertEqual(renamed.changes, [], "same manuscript id must not look like a new record")
        self.storage.apply(renamed)
        self.assertEqual(len(self._read()), 1)

    def test_a_new_number_says_which_paper_it_belongs_to(self):
        title = "A Study of Testable Things: Part I"
        self.storage.apply(self.storage.plan([manuscript(title=title, status="Reject and Resubmit", manuscript_id="TFS-2024-0001")]))
        other = manuscript(title="A Study of Testable Things: Part II", manuscript_id="TFS-2024-0003")
        changes = self.storage.plan([manuscript(title="A study of testable-things - Part I", manuscript_id="TFS-2024-0002"), other]).changes
        self.assertEqual([change["id"] for change in changes], ["TFS-2024-0002", "TFS-2024-0003"])
        self.assertEqual(changes[0]["same_title"], [{"id": "TFS-2024-0001", "status": "Reject and Resubmit"}])
        self.assertEqual(changes[1]["same_title"], [])

    def test_new_number_with_an_old_title_is_a_new_manuscript(self):
        # A resubmission keeps the title but gets a fresh number (0001 vs 0002).
        # Storage used to fall back to the title index even when the row carried an
        # id, so the 20-Oct resubmission was folded into the rejected record and no
        # notification was ever sent.
        self._write(
            {
                "IEEE:id:26-tie-0001": {
                    "id": "26-TIE-0001",
                    "title": "A Study of Testable Things",
                    "status": "Reject with Possibility for Resubmission (03-Jan-2026)",
                    "source": "IEEE",
                    "url": "https://mc.manuscriptcentral.com/tie-ieee",
                    "last_checked": "2026-10-19 11:20:00",
                    "first_seen": "2026-05-24 11:20:00",
                    "archived": True,
                    "archived_at": "2026-10-19 11:20:00",
                    "archive_reason": "terminal_status",
                }
            }
        )
        fresh = manuscript(
            manuscript_id="26-TIE-0002",
            title="A Study of Testable Things",
            status="Awaiting Admin Processing",
        )
        result = self.storage.plan([fresh])
        self.assertEqual(len(result.changes), 1, "the new number must be reported as a new manuscript")
        self.assertTrue(result.changes[0].get("is_new"))
        self.storage.apply(result)
        stored = self._read()
        self.assertEqual(len(stored), 2)
        self.assertIn("IEEE:id:26-tie-0002", stored)
        self.assertTrue(stored["IEEE:id:26-tie-0001"]["archived"])

    def test_legacy_title_keyed_twin_is_folded_into_the_id_keyed_record(self):
        title = "Robust Adaptive Control of State-Constrained Hysteretic Systems"
        self._write(
            {
                "IEEE:id:25-tie-0003": {
                    "id": "25-TIE-0003",
                    "title": title,
                    "status": "Accept (02-Jan-2026)",
                    "source": "IEEE",
                    "url": "https://mc.manuscriptcentral.com/tie-ieee",
                    "last_checked": "2026-10-21 17:02:48",
                    "first_seen": "2025-12-23 11:20:00",
                    "archived": True,
                    "archived_at": "2026-10-21 17:02:48",
                },
                "IEEE:robust adaptive control of state constrained hysteretic systems": {
                    "id": "",
                    "title": title,
                    "status": "Accept (02-Jan-2026)",
                    "source": "IEEE",
                    "url": "https://mc.manuscriptcentral.com/tie-ieee",
                    "last_checked": "2026-10-21 15:16:54",
                    "first_seen": "2026-05-26 12:55:25",
                    "archived": True,
                },
            }
        )
        self.storage.apply(self.storage.plan([]))
        stored = self._read()
        self.assertEqual(len(stored), 1, "the title-keyed twin must not survive")
        self.assertIn("IEEE:id:25-tie-0003", stored)

    def test_legacy_title_keyed_record_is_migrated_without_a_notification_flood(self):
        legacy = {
            "IEEE:a study of testable things": {
                "id": "26-TIE-0001",
                "title": "A study of testable things",
                "status": "Under Review",
                "source": "IEEE",
                "url": "https://mc.manuscriptcentral.com/journal",
                "last_checked": "2026-10-20 11:20:00",
                "first_seen": "2026-10-01 11:20:00",
                "archived": False,
            }
        }
        self._write(legacy)
        result = self.storage.plan([manuscript()])
        self.assertEqual(result.changes, [])
        self.storage.apply(result)
        stored = self._read()
        self.assertEqual(len(stored), 1)
        self.assertIn(":id:", next(iter(stored)))

    # ------------------------------------------------ rows without a number
    TITLE = "A Study of Testable Things in 5G Networks"

    def nameless(self, status="Submitted to Journal", title=TITLE, **more):
        """A row whose number is not there (yet): the monitor puts the title in its place."""
        return {**manuscript(title=title, status=status, manuscript_id=title[:80], source="Elsevier"), **more}

    def numbered(self, number, status):
        return manuscript(title=self.TITLE, status=status, manuscript_id=number, source="Elsevier")

    def rounds(self, *rounds):
        """[(id, old status, new status, is new)] of the mails, one list per round."""
        told = []
        for rows in rounds:
            result = self.storage.plan(rows)
            self.storage.apply(result)
            told.append([(change["id"], change["old_status"], change["new_status"], change["is_new"]) for change in result.changes])
        return told

    def test_a_resubmission_waiting_for_its_number_is_announced_once(self):
        # It was folded into the rejected paper of the same title after every run,
        # and therefore new again in the next one: a mail every four hours.
        old = self.numbered("APEN-D-26-00001", "Reject")
        first = self.rounds([old], [old, self.nameless()], [old, self.nameless()], [old, self.nameless(status="With Editor")])
        self.assertEqual([len(told) for told in first], [1, 1, 0, 1])
        # The number arrives: the same paper, not a third one.
        self.assertEqual(self.rounds([old, self.numbered("APEN-D-26-00002", "With Editor")]), [[]])
        stored = {record["id"]: record for record in self._read().values()}
        self.assertEqual(sorted(stored), ["APEN-D-26-00001", "APEN-D-26-00002"])
        self.assertTrue(stored["APEN-D-26-00001"]["archived"])
        self.assertEqual([step["status"] for step in stored["APEN-D-26-00002"]["history"]], ["Submitted to Journal", "With Editor"])

    def test_a_number_that_is_not_shown_once_changes_nothing(self):
        paper = self.numbered("APEN-D-26-00001", "Under Review")
        told = self.rounds([paper], [self.nameless(status="Under Review")], [paper], [self.nameless(status="Major Revision")], [paper])
        self.assertEqual(told[1:3], [[], []])
        self.assertEqual(told[3], [("APEN-D-26-00001", "Under Review", "Major Revision", False)])
        self.assertEqual([record["id"] for record in self._read().values()], ["APEN-D-26-00001"])

    def test_two_rows_about_one_paper_do_not_take_turns(self):
        rows = [self.nameless(status="Submitted to Journal"), self.numbered("APEN-D-26-00001", "Major Revision")]
        self.assertEqual([len(told) for told in self.rounds(rows, rows, rows[::-1])], [1, 0, 0])
        self.assertEqual(len(self._read()), 1)

    def test_an_ended_paper_without_its_number_is_still_the_ended_one(self):
        ended = self.numbered("APEN-D-26-00001", "Reject")
        self.assertEqual([len(told) for told in self.rounds([ended], [self.nameless(status="Reject")], [ended])], [1, 0, 0])
        self.assertEqual(len(self._read()), 1)

    def test_a_draft_gets_its_first_mail_when_it_is_submitted(self):
        old = self.numbered("APEN-D-26-00001", "Reject")
        draft = self.nameless(status="Incomplete")
        told = self.rounds([draft], [draft, old], [draft, old], [old, self.numbered("APEN-D-26-00002", "Submitted to Journal")])
        self.assertEqual([[(one[0], one[3]) for one in mails] for mails in told],
                         [[], [("APEN-D-26-00001", True)], [], [("APEN-D-26-00002", True)]])

    def test_the_same_title_in_another_journal_is_another_paper(self):
        here = self.numbered("APEN-D-26-00001", "Under Review")
        there = self.nameless(url="https://www.editorialmanager.com/other/")
        self.assertEqual([len(told) for told in self.rounds([here], [here, there], [here, there])], [1, 1, 0])
        self.assertEqual(len(self._read()), 2)

    def test_merging_keeps_the_number_and_the_later_status(self):
        number = {**self.numbered("APEN-D-26-00001", "Under Review"), "last_checked": "2026-10-01 00:00:00"}
        title = {**self.nameless(status="Decision in Process"), "last_checked": "2026-10-02 00:00:00"}
        for pair in ((number, title), (title, number)):
            merged = ManuscriptStorage._prefer_record(*pair)
            self.assertEqual((merged["id"], merged["status"]), ("APEN-D-26-00001", "Decision in Process"))

    # ------------------------------------------------ papers that left the list
    def age(self, hours):
        """Pretend that everything in the file happened `hours` earlier."""
        records = self._read()
        for record in records.values():
            for name in ("last_checked", "missing_since"):
                if record.get(name):
                    moment = datetime.strptime(record[name], STAMP) - timedelta(hours=hours)
                    record[name] = moment.strftime(STAMP)
        self._write(records)

    def test_a_paper_that_left_the_list_is_told_once_after_a_day(self):
        paper, other = manuscript(), manuscript(title="Another study of things", manuscript_id="26-TIE-0002")
        self.rounds([paper, other])
        self.assertEqual(self.rounds([other]), [[]], "one look says little")
        self.assertIn("missing_since", self._read()["IEEE:id:26-tie-0001"])
        self.age(25)
        result = self.storage.plan([other])
        self.assertEqual([(change["id"], change["old_status"], change["missing"]) for change in result.changes],
                         [("26-TIE-0001", "Under Review", True)])
        self.storage.apply(result)
        self.age(25)
        self.assertEqual(self.rounds([other], [paper, other]), [[], []])
        self.assertFalse({"missing_since", "missing_told"} & set(self._read()["IEEE:id:26-tie-0001"]), "back on the list")

    def test_a_paper_is_forgotten_a_month_after_it_left_the_list(self):
        paper, other = manuscript(), manuscript(title="Another study of things", manuscript_id="26-TIE-0002")
        self.rounds([paper, other], [other])
        self.age(29 * 24)
        self.rounds([other])
        self.assertEqual(len(self._read()), 2)
        self.age(2 * 24)
        self.rounds([other])
        self.assertEqual([record["id"] for record in self._read().values()], ["26-TIE-0002"])

    def test_only_a_list_that_was_read_can_lack_a_paper(self):
        elsewhere = {**manuscript(title="Another study of things", manuscript_id="ASE-2026-0001"), "url": "https://mc.manuscriptcentral.com/t-ase"}
        paper = manuscript()
        self.rounds([paper, elsewhere])
        self.age(40 * 24)
        for options, missing in (
            ({}, False),
            ({"read": ["https://mc.manuscriptcentral.com/t-ase"]}, True),
        ):
            with self.subTest(options=options):
                records = self.storage.plan([paper], **options).manuscripts
                self.assertEqual(len(records), 2)
                self.assertEqual("missing_since" in records["IEEE:id:ase-2026-0001"], missing)

    def test_two_accounts_at_one_journal_and_one_cannot_sign_in(self):
        mine, theirs = manuscript(), manuscript(title="Another study of things", manuscript_id="26-TIE-0002")
        self.rounds([mine, theirs])
        both = ["https://mc.manuscriptcentral.com/journal"]
        self.assertNotIn("missing_since", self.storage.plan([mine], read=both, unread=both).manuscripts["IEEE:id:26-tie-0002"])
        self.assertIn("missing_since", self.storage.plan([mine], read=both).manuscripts["IEEE:id:26-tie-0002"])

    def test_an_ended_paper_may_leave_the_list(self):
        self.rounds([manuscript(status="Accept"), manuscript(manuscript_id="26-TIE-0002", title="Another study of things")])
        self.age(40 * 24)
        self.assertFalse(self.storage.plan([manuscript(manuscript_id="26-TIE-0002", title="Another study of things")]).meaningful)

    def test_empty_fetch_does_not_delete_records(self):
        self.storage.apply(self.storage.plan([manuscript()]))
        result = self.storage.plan([])
        self.storage.apply(result)
        self.assertEqual(len(self._read()), 1)

    def test_idle_run_is_not_a_change_even_when_flags_were_absent(self):
        # Older records have no "archived"/"stale" key at all; writing false must
        # not look like a real change, or every run would commit.
        record = dict(manuscript())
        record["first_seen"] = "2026-01-01 00:00:00"
        record["last_checked"] = "2026-10-20 11:20:00"
        # The stage and the first timeline step are written once by the upgrade;
        # that commit is wanted and covered by its own test.
        record["stage"] = "review"
        record["history"] = [{"at": "2026-10-20T11:20:00+00:00", "status": "Under Review", "stage": "review", "start": True}]
        self._write({"IEEE:id:26-TIE-0001": record})
        result = self.storage.plan([manuscript()])
        self.assertFalse(result.meaningful)


class ArchiveKeywordConfigTests(unittest.TestCase):
    def test_configured_vetoes_win_over_keywords(self):
        with unittest.mock.patch.object(Config, "TERMINAL_STATUS_VETOES", ("completed",)):
            self.assertFalse(Config.is_terminal_status("Required Reviews Completed"))
            self.assertTrue(Config.is_terminal_status("Accepted"))


if __name__ == "__main__":
    unittest.main()