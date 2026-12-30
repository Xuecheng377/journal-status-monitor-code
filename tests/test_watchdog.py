"""A timer that no longer starts anything is reported, everything else is not."""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import watchdog
from watchdog import patience, silence

NOW = datetime(2026, 12, 30, 1, 43, tzinfo=timezone.utc)
LIMIT = timedelta(hours=12)


def run(hours_ago, window="2026-12-29T08"):
    started = NOW - timedelta(hours=hours_ago)
    return {"created_at": started.strftime("%Y-%m-%dT%H:%M:%SZ"), "display_title": f"Journal Status Monitor (normal window={window})"}


class SilenceTests(unittest.TestCase):
    def test_a_timer_that_works_is_no_news(self):
        self.assertEqual(silence([run(2), run(6)], LIMIT, NOW), "")

    def test_a_silent_timer_is_reported_with_the_time_of_the_last_check(self):
        text = silence([run(20), run(24)], LIMIT, NOW)
        self.assertIn("20 小时", text)
        self.assertIn("2026-12-29 13:43", text)

    def test_runs_started_by_hand_do_not_hide_it(self):
        self.assertIn("20 小时", silence([run(1, "manual"), run(20)], LIMIT, NOW))

    def test_it_is_said_on_two_days_and_then_once_a_week(self):
        days = [day for day in range(1, 23) if silence([run(24 * day)], LIMIT, NOW)]
        self.assertEqual(days, [1, 2, 8, 15, 22])

    def test_without_a_timer_there_is_nothing_to_watch(self):
        self.assertEqual(silence([], LIMIT, NOW), "")
        self.assertEqual(silence([run(500, "manual")], LIMIT, NOW), "")


class PatienceTests(unittest.TestCase):
    def test_it_follows_the_schedule(self):
        self.assertEqual(patience('{"hours":[9],"reportDay":1,"reportHour":8}'), timedelta(hours=49))
        self.assertEqual(patience('{"hours":[8,20]}'), timedelta(hours=25))

    def test_a_missing_or_odd_schedule_means_the_standard_one(self):
        for text in (None, "", "nonsense", "[]", '{"hours":[]}', '{"hours":[99]}', '{"hours":7}'):
            self.assertEqual(patience(text), timedelta(hours=12), text)


class MainTests(unittest.TestCase):
    def main(self, state="active", hours_ago=20, sent=True):
        now = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
        answers = {"state": state, "workflow_runs": [{**run(0), "created_at": now.strftime("%Y-%m-%dT%H:%M:%SZ")}]}
        with (
            patch.dict("os.environ", {"GITHUB_REPOSITORY": "me/monitor", "GH_TOKEN": "t", "CHECK_SCHEDULE": ""}),
            patch.object(watchdog, "_get", lambda path, token: answers),
            patch.object(watchdog.EmailNotifier, "send_failure_alert", return_value=sent) as mail,
        ):
            return watchdog.main(), mail.call_count

    def test_one_mail_and_a_green_run(self):
        self.assertEqual(self.main(), (0, 1))

    def test_red_when_the_mail_cannot_leave(self):
        self.assertEqual(self.main(sent=False), (1, 1))

    def test_nothing_while_all_is_well_or_the_monitor_is_switched_off(self):
        self.assertEqual(self.main(hours_ago=1), (0, 0))
        self.assertEqual(self.main(state="disabled_manually"), (0, 0))


if __name__ == "__main__":
    unittest.main()
