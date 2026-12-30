"""End-to-end run order without a browser.

The important contract: a status change is only persisted after the email that
announces it was sent, so a broken SMTP configuration retries instead of losing
the change forever.
"""
import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from browser_check import digest, papers_text, site_of
from clock import BEIJING, STAMP, utc_now
from config import Config, PlatformAccount, split_list
from storage import ManuscriptStorage

try:  # selenium is only needed to import monitor, not to exercise run()
    from monitor import JournalMonitor, SignInRefused, attempt_minutes_from_wrangler, should_defer_failure_alert

    SELENIUM_AVAILABLE = True
except Exception:  # pragma: no cover - depends on the environment
    SELENIUM_AVAILABLE = False


REPO_ROOT = Path(__file__).resolve().parents[1]


def frozen_clock(hour, minute):
    """Stand-in for monitor.datetime whose now() is pinned to one Beijing minute."""

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 24, hour, minute, tzinfo=BEIJING).astimezone(tz)

    return FrozenDateTime


class FakeNotifier:
    def __init__(self, send_result=True):
        self.send_result = send_result
        self.changes = []
        self.alerts = []
        self.reports = []

    def send_change_notification(self, changed):
        self.changes.append(changed)
        return self.send_result

    def send_daily_report(self, manuscripts):
        self.reports.append(manuscripts)
        return self.send_result

    def send_failure_alert(self, problems):
        self.alerts.append(problems)
        return True


MANUSCRIPT = {
    "id": "26-TIE-0001",
    "title": "A study of testable things",
    "status": "Under Review",
    "source": "IEEE",
    "url": "https://mc.manuscriptcentral.com/journal",
}


@unittest.skipUnless(SELENIUM_AVAILABLE, "selenium is not installed")
class MonitorRunTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_file = os.path.join(self._tmp.name, "data", "manuscripts.json")
        self.meta_file = os.path.join(self._tmp.name, "data", "manuscripts.meta.json")
        validate = patch.object(Config, "validate", classmethod(lambda cls, mode: None))
        validate.start()
        self.addCleanup(validate.stop)

    def make_monitor(self, notifier, manuscripts=(MANUSCRIPT,), problems=()):
        monitor = JournalMonitor.__new__(JournalMonitor)
        monitor.storage = ManuscriptStorage(self.data_file)
        monitor.notifier = notifier
        monitor._new_session = lambda: None
        monitor.driver = None
        monitor.collect_manuscripts = lambda: (list(manuscripts), list(problems))
        return monitor

    @staticmethod
    def collect(monitor, fetch, names, sites=None):
        """The real collect_manuscripts with `fetch` in place of a browser."""
        monitor.fetch_ieee_manuscripts = fetch
        accounts = [
            PlatformAccount(name, "a@example.com", "pw", f"https://mc.manuscriptcentral.com/{sites[index] if sites else f'site{index}'}")
            for index, name in enumerate(names)
        ]
        with patch.object(Config, "configured_platforms", classmethod(lambda cls: accounts)), patch("monitor.time.sleep"):
            return JournalMonitor.collect_manuscripts(monitor)

    def outputs(self, monitor, mode):
        """(exit code, last value of each step output) of one run."""
        path = os.path.join(self._tmp.name, "outputs")
        open(path, "w", encoding="utf-8").close()
        with patch.dict(os.environ, {"GITHUB_OUTPUT": path}):
            code = monitor.run(mode)
        with open(path, encoding="utf-8") as handle:
            return code, dict(line.strip().split("=", 1) for line in handle if line.strip())

    def stored(self):
        with open(self.data_file, "r", encoding="utf-8") as handle:
            return json.load(handle)

    def test_failed_notification_leaves_state_unchanged_and_fails_the_run(self):
        notifier = FakeNotifier(send_result=False)
        monitor = self.make_monitor(notifier)
        self.assertEqual(monitor.run("normal"), 1)
        self.assertFalse(os.path.exists(self.data_file))
        # Same change is offered again on the next run.
        self.assertEqual(monitor.run("normal"), 1)
        self.assertEqual(len(notifier.changes), 2)

    def test_successful_notification_persists_the_new_status(self):
        notifier = FakeNotifier(send_result=True)
        monitor = self.make_monitor(notifier)
        self.assertEqual(monitor.run("normal"), 0)
        self.assertEqual(len(notifier.changes), 1)
        record = next(iter(self.stored().values()))
        self.assertEqual(record["status"], "Under Review")

    def test_a_scheduled_run_is_skipped_when_the_browser_has_just_seen_the_same(self):
        monitor = self.make_monitor(FakeNotifier())
        self.assertEqual(monitor.run("normal"), 0)
        before = self.stored()
        asked = []
        monitor.collect_manuscripts = lambda: (asked.append(1), ([dict(MANUSCRIPT)], []))[1]
        site = site_of(MANUSCRIPT["url"])
        account = PlatformAccount(name="IEEE", email="me@example.com", password="x", url=MANUSCRIPT["url"])
        mark = [time.time() - 600, digest(papers_text(before, site))]
        note = json.dumps({"every": 2, "marks": {digest(f"{site}|me@example.com"): mark}})
        with patch.object(Config, "configured_platforms", classmethod(lambda cls: [account])):
            for mode, window, text, looks in (
                ("normal", "2026-12-29T08", note, 0),
                ("normal", "2026-12-29T08", "", 1),
                ("normal", "manual", note, 1),
                ("daily_report", "2026-12-29T08", note, 1),
            ):
                with self.subTest(mode=mode, window=window, note=bool(text)):
                    asked.clear()
                    with patch.dict(os.environ, {"BROWSER_CHECK": text, "RUN_WINDOW": window}):
                        self.assertEqual(monitor.run(mode), 0)
                    self.assertEqual(len(asked), looks)
                    self.assertEqual("跳过" in monitor._summary["note"], not looks)

    def test_empty_fetch_fails_the_run_and_does_not_pretend_success(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, manuscripts=())
        with patch.object(Config, "FAIL_ON_EMPTY", True):
            self.assertEqual(monitor.run("normal"), 1)

    def test_account_failure_alerts_and_fails_but_still_notifies_changes(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, problems=["IEEE fetch failed: login rejected"])
        self.assertEqual(monitor.run("normal"), 1)
        self.assertEqual(len(notifier.alerts), 1)
        self.assertIn("login rejected", notifier.alerts[0][0])
        self.assertEqual(len(notifier.changes), 1)

    def test_failure_alert_emits_data_changed_so_the_cooldown_gets_committed(self):
        # The commit step is gated on this output. Emitting "false" from the
        # later _apply() skipped the commit, so the alert cooldown reset and the
        # next window mailed the same failure again.
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, problems=["IEEE fetch failed: Just a moment..."])
        output_path = os.path.join(self._tmp.name, "github_output")
        with open(output_path, "w", encoding="utf-8"):
            pass
        with patch.dict(os.environ, {"GITHUB_OUTPUT": output_path}):
            self.assertEqual(monitor.run("normal"), 1)
        with open(output_path, "r", encoding="utf-8") as handle:
            emitted = [line.strip() for line in handle if line.strip()]
        self.assertIn("data_changed=true", emitted)
        self.assertEqual(emitted[-1], "data_changed=true", "the last emitted value wins")

    def test_run_without_changes_and_without_problems_does_not_ask_for_a_commit(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier)
        output_path = os.path.join(self._tmp.name, "github_output_quiet")
        with open(output_path, "w", encoding="utf-8"):
            pass
        with patch.dict(os.environ, {"GITHUB_OUTPUT": output_path}):
            self.assertEqual(monitor.run("normal"), 0)  # first run announces the new paper
            with open(output_path, "w", encoding="utf-8"):
                pass
            self.assertEqual(monitor.run("normal"), 0)  # nothing changed this time
        with open(output_path, "r", encoding="utf-8") as handle:
            emitted = [line.strip() for line in handle if line.strip()]
        self.assertEqual(emitted[-1], "data_changed=false")

    def test_repeated_failures_are_alerted_once_per_cooldown(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, problems=["IEEE fetch failed: Just a moment..."])
        monitor.run("normal")
        monitor.run("normal")
        monitor.run("normal")
        self.assertEqual(len(notifier.alerts), 1, "a repeating fault must not spam the inbox")

    def test_first_wake_up_of_a_window_stays_quiet_until_the_fallback_is_used(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, problems=["IEEE fetch failed: Just a moment..."])
        with patch.dict(os.environ, {"RUN_WINDOW": "2026-10-24T08"}):
            with patch("monitor.datetime", frozen_clock(8, 17)):
                self.assertEqual(monitor.run("normal"), 1)
            self.assertEqual(notifier.alerts, [], "the :27 retry has not run yet")
            with patch("monitor.datetime", frozen_clock(8, 27)):
                self.assertEqual(monitor.run("normal"), 1)
            self.assertEqual(notifier.alerts, [], "the :37 retry is still coming")
            with patch("monitor.datetime", frozen_clock(8, 37)):
                self.assertEqual(monitor.run("normal"), 1)
        self.assertEqual(len(notifier.alerts), 1, "the last wake-up is the one that mails")

    def test_recovered_window_never_mails(self):
        notifier = FakeNotifier()
        failing = self.make_monitor(notifier, problems=["IEEE fetch failed: Just a moment..."])
        with patch.dict(os.environ, {"RUN_WINDOW": "2026-10-24T08"}):
            with patch("monitor.datetime", frozen_clock(8, 17)):
                self.assertEqual(failing.run("normal"), 1)
        healthy = self.make_monitor(FakeNotifier())
        with patch.dict(os.environ, {"RUN_WINDOW": "2026-10-24T08"}):
            with patch("monitor.datetime", frozen_clock(8, 27)):
                self.assertEqual(healthy.run("normal"), 0)
        self.assertEqual(notifier.alerts, [], "a fallback that worked must not page the inbox")

    def test_daily_report_with_no_active_manuscripts_is_not_a_failure(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(
            notifier, manuscripts=({**MANUSCRIPT, "status": "Accept"},)
        )
        self.assertEqual(monitor.run("normal"), 0)  # archived on first sight
        self.assertEqual(monitor.run("daily_report"), 0)
        self.assertEqual(notifier.reports, [])
        meta_file = os.path.join(os.path.dirname(self.data_file), "manuscripts.meta.json")
        meta = {}
        if os.path.exists(meta_file):
            with open(meta_file, "r", encoding="utf-8") as handle:
                meta = json.load(handle)
        # Nothing active is a normal state: the report is skipped and recorded as
        # sent so the following windows do not retry it all day.
        self.assertIn("last_daily_report_date", meta)

    def test_first_seen_manuscript_is_announced_even_when_submitted(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(
            notifier, manuscripts=({**MANUSCRIPT, "status": "Submitted"},)
        )
        self.assertEqual(monitor.run("normal"), 0)
        self.assertEqual(len(notifier.changes), 1)
        self.assertTrue(notifier.changes[0][0].get("is_new"))

    def test_first_seen_terminal_manuscript_is_announced_and_archived(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(
            notifier, manuscripts=({**MANUSCRIPT, "status": "Reject with Possibility for Resubmission"},)
        )
        self.assertEqual(monitor.run("normal"), 0)
        self.assertEqual(len(notifier.changes), 1)
        data_file = self.data_file
        with open(data_file, "r", encoding="utf-8") as handle:
            record = next(iter(json.load(handle).values()))
        self.assertTrue(record["archived"])

    def test_account_that_parses_zero_rows_is_reported_as_a_problem(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, manuscripts=(), problems=())
        manuscripts, problems = self.collect(monitor, lambda account: [], ["IEEE"])
        self.assertEqual(manuscripts, [])
        self.assertEqual(len(problems), 1)
        self.assertIn("parsed 0 manuscripts", problems[0])

    def test_allow_empty_accounts_permits_an_empty_account(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier, manuscripts=(), problems=())
        # As the setting is read from the environment: in lower case.
        with patch.object(Config, "ALLOW_EMPTY_ACCOUNTS", tuple(split_list("IEEE#2"))):
            monitor.collect_manuscripts = lambda: self.collect(monitor, lambda account: [], ["IEEE#2"])
            self.assertEqual(monitor.collect_manuscripts(), ([], []))
            self.assertEqual(monitor.run("normal"), 0, "nothing was expected, so nothing is wrong")
            _, problems = self.collect(monitor, lambda account: [], ["IEEE", "IEEE#2"])
        self.assertEqual(len(problems), 1)
        self.assertEqual(notifier.alerts, [])

    def test_a_sent_weekly_report_is_committed_even_when_no_paper_changed(self):
        # The date went into the meta file, but only a changed paper made the
        # workflow commit it. The next try of the window sent the report again.
        notifier = FakeNotifier()
        self.make_monitor(notifier).run("normal")
        for problems, code in (([], 0), (["IEEE#2 fetch failed: blocked"], 1)):
            with self.subTest(problems=problems):
                notifier.reports.clear()
                os.path.exists(self.meta_file) and os.remove(self.meta_file)
                self.assertEqual(self.outputs(self.make_monitor(notifier, problems=problems), "daily_report"), (code, {"data_changed": "true"}))
                self.make_monitor(notifier, problems=problems).run("daily_report")
                self.assertEqual(len(notifier.reports), 1)

    def test_a_report_that_went_out_is_committed_when_the_change_mail_fails(self):
        notifier = FakeNotifier()
        notifier.send_daily_report = lambda manuscripts: True
        notifier.send_result = False
        self.assertEqual(self.outputs(self.make_monitor(notifier), "daily_report"), (1, {"data_changed": "true"}))

    def test_a_crash_is_reported_by_mail(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier)

        def crash():
            raise RuntimeError("no browser")

        monitor.collect_manuscripts = crash
        with self.assertRaises(RuntimeError):
            monitor.run("normal")
        self.assertIn("no browser", notifier.alerts[0][0])

    def test_another_failing_account_is_not_silenced_by_the_cooldown(self):
        notifier = FakeNotifier()
        for failing, alerts in ((["IEEE"], 1), (["IEEE"], 1), (["Elsevier"], 2), (["Elsevier"], 2), (["Elsevier", "IEEE"], 3)):
            monitor = self.make_monitor(notifier, problems=[f"{name} fetch failed" for name in failing])
            monitor._unread = {name: "https://mc.manuscriptcentral.com/x" for name in failing}
            monitor.run("normal")
            self.assertEqual(len(notifier.alerts), alerts, failing)

    def test_a_refused_password_is_not_tried_again_and_again(self):
        notifier = FakeNotifier()
        asked = []

        def refuse(account):
            asked.append(account.name)
            if account.name == "IEEE#2":
                raise SignInRefused("登录被拒绝")
            return [dict(MANUSCRIPT)]

        def round_of(window, fetch=refuse):
            asked.clear()
            monitor = self.make_monitor(notifier)
            monitor.collect_manuscripts = lambda: self.collect(monitor, fetch, ["IEEE", "IEEE#2"])
            with patch.dict(os.environ, {"RUN_WINDOW": window}):
                code, outputs = self.outputs(monitor, "normal")
            return code, list(asked), outputs.get("data_changed"), monitor._summary["problems"]

        both, first = ["IEEE", "IEEE#2"], ["IEEE"]
        # Once may be a mistake of the site, twice is an answer. Never within a run.
        self.assertEqual(round_of("2026-12-29T08")[:3], (1, both, "true"))
        self.assertEqual(round_of("2026-12-29T08")[:3], (1, both, "true"))
        code, names, _, problems = round_of("2026-12-29T08")
        self.assertEqual((code, names), (1, first))
        self.assertIn("连续 2 次被网站拒绝", problems[0])
        # By hand it is tried at once, and a day later by itself.
        self.assertEqual(round_of("manual")[1], both)
        self.assertEqual(round_of("2026-12-29T12")[1], first)
        meta = json.loads(Path(self.meta_file).read_text(encoding="utf-8"))
        self.assertEqual(meta["refused"]["IEEE#2"]["times"], 3)
        meta["refused"]["IEEE#2"]["at"] = (utc_now() - timedelta(hours=25)).strftime(STAMP)
        Path(self.meta_file).write_text(json.dumps(meta), encoding="utf-8")
        # A sign-in that works forgets it all.
        self.assertEqual(round_of("2026-12-30T08", lambda account: asked.append(account.name) or [dict(MANUSCRIPT)])[:3], (0, both, "true"))
        self.assertEqual(json.loads(Path(self.meta_file).read_text(encoding="utf-8"))["refused"], {})

    def test_every_try_after_a_failure_gets_a_new_browser(self):
        monitor = self.make_monitor(FakeNotifier())
        sessions = []
        monitor._new_session = lambda: sessions.append(len(sessions))
        answers = iter([RuntimeError("tab crashed"), [dict(MANUSCRIPT)], [dict(MANUSCRIPT)]])

        def fetch(account):
            answer = next(answers)
            if isinstance(answer, Exception):
                raise answer
            return answer

        _, problems = self.collect(monitor, fetch, ["IEEE", "IEEE#2"])
        self.assertEqual(problems, [])
        self.assertEqual(len(sessions), 2, "one to begin with, one after the crash, none for the next account")

    def test_a_second_account_at_one_journal_gets_a_browser_of_its_own(self):
        """Signed in as the first one, the site would show the first one's list."""
        monitor = self.make_monitor(FakeNotifier())
        steps = []
        monitor._new_session = lambda: steps.append("new browser")

        def fetch(account):
            steps.append(account.name)
            return [dict(MANUSCRIPT)]

        self.collect(monitor, fetch, ["IEEE", "IEEE#2", "IEEE#3"], sites=["tie-ieee", "t-ase", "tie-ieee"])
        self.assertEqual(steps, ["new browser", "IEEE", "IEEE#2", "new browser", "IEEE#3"])

    def test_retries_stop_when_the_time_is_used_up(self):
        monitor = self.make_monitor(FakeNotifier())
        asked = []

        def fetch(account):
            asked.append(account.name)
            raise RuntimeError("blocked")

        with patch.object(Config, "ACCOUNT_RETRIES", 2):
            self.collect(monitor, fetch, ["IEEE", "IEEE#2"])
            self.assertEqual(asked, ["IEEE"] * 3 + ["IEEE#2"] * 3)
            asked.clear()
            with patch.object(Config, "RETRY_BUDGET_MINUTES", -1):
                self.collect(monitor, fetch, ["IEEE", "IEEE#2"])
        self.assertEqual(asked, ["IEEE", "IEEE#2"], "every account still gets its first try")

    def test_a_failing_account_does_not_lose_its_papers(self):
        other = {**MANUSCRIPT, "id": "ASE-2026-0001", "title": "Another study of things", "url": "https://mc.manuscriptcentral.com/site1/x"}
        mine = {**MANUSCRIPT, "url": "https://mc.manuscriptcentral.com/site0/x"}
        notifier = FakeNotifier()

        def round_of(broken=""):
            def fetch(account):
                if account.name == broken:
                    raise RuntimeError("blocked")
                return [dict(mine if account.name == "IEEE" else other)]

            monitor = self.make_monitor(notifier)
            monitor.collect_manuscripts = lambda: self.collect(monitor, fetch, ["IEEE", "IEEE#2"])
            return monitor.run("normal")

        self.assertEqual(round_of(), 0)
        # The file is only committed when something changes: after a quiet month
        # every date in it is a month old.
        old = (utc_now() - timedelta(days=45)).strftime(STAMP)
        records = {key: {**record, "last_checked": old} for key, record in self.stored().items()}
        Path(self.data_file).write_text(json.dumps(records), encoding="utf-8")
        self.assertEqual(round_of(broken="IEEE#2"), 1)
        self.assertEqual(len(self.stored()), 2)
        self.assertFalse(any("missing_since" in record for record in self.stored().values()))
        self.assertEqual(round_of(), 0)
        self.assertEqual(len(notifier.changes), 1, "only the first round had anything to tell")

    def test_daily_report_uses_active_manuscripts_only(self):
        notifier = FakeNotifier()
        monitor = self.make_monitor(notifier)
        monitor.run("normal")
        self.assertEqual(monitor.run("daily_report"), 0)
        self.assertEqual(len(notifier.reports), 1)
        self.assertEqual(len(notifier.reports[0]), 1)


@unittest.skipUnless(SELENIUM_AVAILABLE, "selenium is not installed")
class FailureAlertTimingTests(unittest.TestCase):
    """The mail only fires once the window has no fallback wake-up left."""

    def test_cron_minutes_are_read_from_the_worker_config(self):
        text = (REPO_ROOT / "cloudflare-scheduler" / "wrangler.toml").read_text(encoding="utf-8")
        self.assertEqual(attempt_minutes_from_wrangler(text), [17, 27, 37])

    def test_unparsable_cron_falls_back_to_alerting(self):
        self.assertEqual(attempt_minutes_from_wrangler("crons = [\"* * * * *\"]"), [])
        self.assertEqual(attempt_minutes_from_wrangler("no triggers here"), [])

    def test_first_attempt_defers(self):
        defer, reason = should_defer_failure_alert(
            "2026-10-24T08", [17, 27, 37], datetime(2026, 10, 24, 8, 17, tzinfo=BEIJING)
        )
        self.assertTrue(defer)
        self.assertIn(":27", reason)
        self.assertIn(":37", reason)

    def test_reason_only_lists_the_wake_ups_that_are_still_ahead(self):
        defer, reason = should_defer_failure_alert(
            "2026-10-24T08", [17, 27, 37], datetime(2026, 10, 24, 8, 27, tzinfo=BEIJING)
        )
        self.assertTrue(defer)
        self.assertIn(":37", reason)
        self.assertNotIn(":17", reason)

    def test_last_attempt_alerts(self):
        for minute in (37, 41):
            defer, _ = should_defer_failure_alert(
                "2026-10-24T08", [17, 27, 37], datetime(2026, 10, 24, 8, minute, tzinfo=BEIJING)
            )
            self.assertFalse(defer, f"{minute} 分已经是最后一次唤醒")

    def test_manual_dispatch_alerts_at_once_because_nothing_will_retry_it(self):
        for window in ("", "manual", "manual-verify-3"):
            defer, _ = should_defer_failure_alert(window, [17, 27, 37], datetime(2026, 10, 24, 8, 17, tzinfo=BEIJING))
            self.assertFalse(defer)

    def test_single_wake_up_schedule_alerts_at_once(self):
        defer, _ = should_defer_failure_alert(
            "2026-10-24T08", [17], datetime(2026, 10, 24, 8, 17, tzinfo=BEIJING)
        )
        self.assertFalse(defer)

    def test_switched_off_keeps_the_old_behaviour(self):
        defer, _ = should_defer_failure_alert(
            "2026-10-24T08", [17, 27, 37], datetime(2026, 10, 24, 8, 17, tzinfo=BEIJING), enabled=False
        )
        self.assertFalse(defer)


if __name__ == "__main__":
    unittest.main()