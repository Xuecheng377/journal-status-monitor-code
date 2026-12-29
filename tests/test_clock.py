"""Times are stored in UTC and shown in Beijing time."""
import unittest
from datetime import datetime, timedelta

from clock import STAMP, beijing_stamp, beijing_today, shown, utc_stamp


class ClockTests(unittest.TestCase):
    def test_a_stored_time_is_shown_eight_hours_later(self):
        self.assertEqual(shown("2026-10-21 22:00:00"), "2026-10-22 06:00:00")
        self.assertEqual(shown("2026-12-31 16:30:05"), "2027-01-01 00:30:05")

    def test_anything_else_is_left_alone(self):
        self.assertEqual(shown(None), "")
        self.assertEqual(shown("yesterday"), "yesterday")

    def test_now_does_not_depend_on_the_clock_setting_of_the_computer(self):
        stored, now = utc_stamp(), beijing_stamp()
        gap = datetime.strptime(now, STAMP) - datetime.strptime(stored, STAMP)
        self.assertLess(abs(gap - timedelta(hours=8)), timedelta(seconds=5))
        self.assertIn(beijing_today(), {now[:10], beijing_stamp()[:10]})


if __name__ == "__main__":
    unittest.main()
