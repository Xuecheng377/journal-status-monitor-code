"""Parser regression tests driven by a fake WebDriver (no browser needed)."""
import contextlib
import io
import unittest
from unittest.mock import patch

from selenium.common.exceptions import StaleElementReferenceException, TimeoutException
from selenium.webdriver.common.by import By

from monitor import JournalMonitor


class FakeCell:
    def __init__(self, text, label=""):
        self.text = text
        self._label = label

    def get_attribute(self, name):
        return self._label if name == "data-label" else ""


class FakeRow:
    """Cells are plain text, or (column label, text) for a labelled table."""

    def __init__(self, cells):
        self._cells = [
            FakeCell(cell[1], cell[0]) if isinstance(cell, tuple) else FakeCell(cell) for cell in cells
        ]

    def find_elements(self, by, selector):
        if by == By.TAG_NAME and selector == "td":
            return self._cells
        return []

    def find_element(self, by, selector):
        raise RuntimeError("no ancestor table in the fake row")


class FakeDriver:
    def __init__(self, rows):
        self._rows = [FakeRow(cells) for cells in rows]

    def find_elements(self, by, selector):
        if by == By.TAG_NAME and selector == "table":
            return [object()]
        if by == By.XPATH and selector == "//table//tr[td]":
            return self._rows
        return []

    def find_element(self, by, selector):
        class Body:
            text = ""

        return Body()


def parse(rows, source="IEEE"):
    monitor = JournalMonitor.__new__(JournalMonitor)
    monitor.driver = FakeDriver(rows)
    return monitor._parse_table_rows(source, "https://mc.manuscriptcentral.com/journal")


def setUpModule():
    # Nothing arrives late in a fake page.
    waiting = patch("monitor.TABLE_WAIT_SECONDS", 0)
    waiting.start()
    unittest.addModuleCleanup(waiting.stop)


class ParsingTests(unittest.TestCase):
    def test_parses_title_id_and_status(self):
        manuscripts = parse(
            [
                ["26-TIE-0001", "A Study of Testable Things", "Under Review"],
            ]
        )
        self.assertEqual(len(manuscripts), 1)
        record = manuscripts[0]
        self.assertEqual(record["id"], "26-TIE-0001")
        self.assertEqual(record["status"], "Under Review")
        self.assertIn("A Study of Testable Things", record["title"])
        self.assertEqual(record["source"], "IEEE")

    def test_status_history_uses_the_top_line_as_current_status(self):
        manuscripts = parse(
            [
                [
                    "26-TIE-0001",
                    "A Study of Testable Things",
                    "Under Review\nAccept (02-Jan-2026)",
                ],
            ]
        )
        self.assertEqual(len(manuscripts), 1)
        self.assertEqual(manuscripts[0]["status"], "Under Review")
        self.assertNotIn("Accept", manuscripts[0]["title"])

    def test_navigation_rows_are_ignored(self):
        manuscripts = parse(
            [
                ["Log Out", "Help", "Instructions"],
                ["26-TIE-0001", "A Study of Testable Things", "Under Review"],
            ]
        )
        self.assertEqual(len(manuscripts), 1)
        self.assertEqual(manuscripts[0]["id"], "26-TIE-0001")

    def test_duplicate_rows_for_one_manuscript_are_merged(self):
        manuscripts = parse(
            [
                ["26-TIE-0001", "A Study of Testable Things", "Under Review"],
                ["26-TIE-0001", "A Study of Testable Things", "Decision in Process"],
            ]
        )
        self.assertEqual(len(manuscripts), 1)
        # The further-along status wins for a duplicated row.
        self.assertEqual(manuscripts[0]["status"], "Decision in Process")

    def test_resubmission_with_the_same_title_is_a_separate_manuscript(self):
        """26-TIE-0002 is a fresh 20-Oct submission of the rejected 26-TIE-0001.

        Keying the parse on the title collapsed the two rows into one, so the new
        manuscript never reached storage and never produced a notification.
        """
        title = "A Study of Testable Things with Payload"
        manuscripts = parse(
            [
                [
                    "26-TIE-0002 (REX-PROD-2-0000AAAA-0000-0000-0000-000000000001)",
                    title,
                    "Awaiting Admin Processing",
                    "Submitting Author: Doe, Jane",
                    "20-Oct-2026",
                ],
                [
                    "26-TIE-0001 (REX-PROD-2-0000BBBB-0000-0000-0000-000000000002)",
                    title,
                    "Reject with Possibility for Resubmission (03-Jan-2026)",
                    "Submitting Author: Doe, Jane",
                    "24-May-2026",
                ],
            ]
        )
        self.assertEqual(len(manuscripts), 2)
        ids = sorted(item["id"] for item in manuscripts)
        self.assertEqual(ids, ["26-TIE-0001", "26-TIE-0002"])
        by_id = {item["id"]: item for item in manuscripts}
        self.assertEqual(by_id["26-TIE-0002"]["status"], "Awaiting Admin Processing")

    def test_revision_row_collapses_into_the_base_manuscript(self):
        title = "A Longer Study of Testable Things in Changing Conditions"
        manuscripts = parse(
            [
                ["25-TIE-0003", title, "Major Revisions (01-Jan-2026)", "a revision has been submitted"],
                ["25-TIE-0003.R1", title, "Accept (02-Jan-2026)"],
            ]
        )
        self.assertEqual(len(manuscripts), 1)
        self.assertEqual(manuscripts[0]["status"], "Accept (02-Jan-2026)")

    def test_revision_suffix_helpers(self):
        self.assertEqual(JournalMonitor._manuscript_base_id("25-TIE-0003.R1"), "25-TIE-0003")
        self.assertEqual(JournalMonitor._manuscript_base_id("25-TIE-0003"), "25-TIE-0003")
        self.assertEqual(JournalMonitor._revision_number("25-TIE-0003.R2"), 2)
        self.assertEqual(JournalMonitor._revision_number("25-TIE-0003"), 0)

    def test_empty_table_returns_empty_list(self):
        self.assertEqual(parse([]), [])

    def test_missing_table_raises_instead_of_reporting_success(self):
        class NoTableDriver:
            def find_elements(self, by, selector):
                return []

            def find_element(self, by, selector):
                class Body:
                    text = ""

                return Body()

        monitor = JournalMonitor.__new__(JournalMonitor)
        monitor.driver = NoTableDriver()
        with self.assertRaises(RuntimeError):
            monitor._parse_table_rows("IEEE", "https://mc.manuscriptcentral.com/journal")

    def test_page_that_reports_no_submissions_is_not_an_error(self):
        class EmptyAccountDriver:
            def find_elements(self, by, selector):
                return []

            def find_element(self, by, selector):
                class Body:
                    text = "You have no manuscripts in this journal."

                return Body()

        monitor = JournalMonitor.__new__(JournalMonitor)
        monitor.driver = EmptyAccountDriver()
        self.assertEqual(monitor._parse_table_rows("IEEE", "https://mc.manuscriptcentral.com/journal"), [])

    def test_date_token_is_not_used_as_manuscript_id(self):
        self.assertEqual(JournalMonitor._pick_manuscript_id(["27-Mar-2026"]), "")
        self.assertTrue(JournalMonitor._looks_like_non_manuscript_id("2026"))


class StatusWordingTests(unittest.TestCase):
    """A wording the parser does not know must never turn into the manuscript ID."""

    ID = "26-TIE-0001"
    TITLE = "A Longer Study of Testable Things"

    def _labelled(self, status, title=None):
        return [
            ("status", status),
            ("ID", self.ID),
            ("title", title or self.TITLE),
            ("created", "01-Oct-2026"),
            ("submitted", "02-Oct-2026"),
        ]

    def _assert_row(self, row, status, title=None):
        manuscripts = parse([row])
        self.assertEqual(len(manuscripts), 1)
        self.assertEqual(manuscripts[0]["status"], status)
        self.assertEqual(manuscripts[0]["id"], self.ID)
        self.assertEqual(manuscripts[0]["title"], title or self.TITLE)

    def test_common_statuses_without_a_labelled_column(self):
        for status in (
            "Revise and Resubmit (18-Nov-2026)",
            "Revise & Resubmit",
            "In Production",
            "In Press",
            "Under Consideration",
            "Transferred",
            "Transfer Pending",
            "Completed",
            "Draft",
        ):
            with self.subTest(status=status):
                self._assert_row([status, self.ID, self.TITLE, "01-Oct-2026", "02-Oct-2026"], status)
                self._assert_row([self.ID, self.TITLE, status, "02-Oct-2026"], status)

    def test_labelled_status_column_is_shown_verbatim(self):
        for status in ("In Production", "Zebra Stage", "Evaluation Round 12", "外审中"):
            with self.subTest(status=status):
                self._assert_row(self._labelled(status), status)

    def test_unknown_wording_without_a_label_is_not_the_id_title_or_date(self):
        self._assert_row(
            [self.ID, self.TITLE, "01-Oct-2026", "Submitting Author: Doe, Jane", "Zebra Stage"],
            "Zebra Stage",
        )
        manuscripts = parse([[self.ID, self.TITLE, "01-Oct-2026"]])
        self.assertEqual(manuscripts[0]["status"], "Unknown")

    def test_editor_names_and_links_in_the_status_cell_are_skipped(self):
        self._assert_row(
            self._labelled("ADM: Smith, John\nAE: Doe, Jane\nZebra Stage\n(18-Nov-2026)\nContact Journal"),
            "Zebra Stage (18-Nov-2026)",
        )

    def test_status_words_in_the_title_do_not_replace_the_status(self):
        for title in ("A Review of Editor Decision Processes", "Production Transfer of Completed Revisions"):
            with self.subTest(title=title):
                self._assert_row(self._labelled("Zebra Stage", title), "Zebra Stage", title)

    def test_long_status_cell_is_not_mistaken_for_the_title(self):
        self._assert_row(
            self._labelled("Waiting for the office to do something unusual\nContact Journal"),
            "Waiting for the office to do something unusual",
        )

    def test_short_title_is_not_replaced_by_a_date(self):
        for status in ("Under Review", "In Production"):
            with self.subTest(status=status):
                self._assert_row(self._labelled(status, "Short title"), status, "Short title")

    def test_submission_date_comes_from_its_own_column(self):
        self.assertEqual(parse([self._labelled("Under Review")])[0]["submitted_at"], "2026-10-02")
        self.assertEqual(parse([[self.ID, self.TITLE, "Under Review", "02-Oct-2026"]])[0]["submitted_at"], "")

    def test_status_date_column_is_not_the_status_column(self):
        self._assert_row(
            [
                ("Manuscript Number", self.ID),
                ("Title", self.TITLE),
                ("Status Date", "Dec 12, 2026"),
                ("Current Status", "Zebra Stage"),
            ],
            "Zebra Stage",
        )

    def test_known_wording_still_wins_inside_the_status_cell(self):
        self._assert_row(
            self._labelled("ADM: Smith, John\nUnder Review (01-Dec-2026)\nContact Journal"),
            "Under Review (01-Dec-2026)",
        )
        # Newest line on top: production follows the accept decision.
        self._assert_row(self._labelled("In Production\nAccept (02-Jan-2026)"), "In Production")

    def test_revise_decision_outranks_an_older_duplicate_row(self):
        manuscripts = parse(
            [
                [self.ID, self.TITLE, "Under Review"],
                [self.ID, self.TITLE, "Revise and Resubmit"],
            ]
        )
        self.assertEqual([item["status"] for item in manuscripts], ["Revise and Resubmit"])


class NavigationRowTests(unittest.TestCase):
    """Menu rows are skipped by their labels, never by a word in a paper title."""

    def test_titles_with_menu_words_are_kept(self):
        for title in (
            "Extremum Seeking Control: Recent Research",
            "Search-Based Control of Robots under Uncertainty",
            "Helpful Observers for Nonlinear Systems with Delay",
            "Stability in Terms of Linear Matrix Inequalities",
            "Differential Privacy for Networked Control Systems",
            "Robots That Help Humans Follow Instructions",
        ):
            for number in ("26-TIE-0001", "TII-26-1234.R1", "26-TIE-0001 (REX-PROD-2-0000AAAA-0000-0000-0000-000000000001)"):
                with self.subTest(title=title, number=number):
                    manuscripts = parse([["Under Review", number, title, "01-Oct-2026", "02-Oct-2026"]])
                    self.assertEqual([item["title"] for item in manuscripts], [title])

    def test_menu_search_and_footer_rows_are_still_skipped(self):
        for row in (
            ["Log Out", "Help", "Instructions"],
            ["Instructions & Forms Help Log Out", "Author", "Review"],
            ["Search", "Manuscript Status", "Submitted"],
            ["Search by title or manuscript number", "Submitted after 2026", "Go to results page"],
            ["Terms and Conditions of Use", "Privacy Policy", "Version 12 of the submission system"],
            ["Create New Submission", "Submitted Manuscripts", "26-TIE-0001"],
        ):
            with self.subTest(row=row):
                self.assertEqual(parse([row]), [])

    def test_page_layout_row_around_the_list_is_still_skipped(self):
        # td lookups include nested tables, so an outer layout row carries the
        # whole page in one cell and the real cells after it.
        inner = ["Under Review", "26-TIE-0001", "A Study of Testable Things", "02-Oct-2026"]
        for menu in ("Author Dashboard\nHelp\nLog Out", "Search\nSubmitted Manuscripts", "Search the list below"):
            with self.subTest(menu=menu):
                manuscripts = parse([[menu + "\n" + "\n".join(inner), *inner], inner])
                self.assertEqual(len(manuscripts), 1)
                self.assertEqual(manuscripts[0]["title"], "A Study of Testable Things")
                self.assertEqual(manuscripts[0]["status"], "Under Review")


    def test_a_row_without_a_number_is_kept_and_its_title_stays_out_of_the_log(self):
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            (record,) = parse([["Submitted to Journal", "A Study of Testable Things under Changing Conditions", "02-Oct-2026"]])
        self.assertEqual(record["id"], record["title"])
        self.assertIn("without a manuscript number", printed.getvalue())
        self.assertNotIn("Testable", printed.getvalue())


class RevisionRowTests(unittest.TestCase):
    TITLE = "A Study of Testable Things under Changing Conditions"
    REX = " (REX-PROD-2-0000AAAA-0000-0000-0000-00000000000{})"

    def _parse(self, *rows):
        return [(item["id"], item["revision"], item["status"]) for item in parse([list(row) for row in rows])]

    def test_submitted_revision_replaces_the_old_decision(self):
        for base in ("26-TIE-0001", "TII-26-1234", "ASE-2025-0001"):
            for old_suffix, new_suffix in (("", ""), (self.REX.format(1), self.REX.format(2))):
                old = [base + old_suffix, self.TITLE, "Major Revision (01-Nov-2026)", "02-Oct-2026"]
                new = [base + ".R1" + new_suffix, self.TITLE, "Under Review", "20-Nov-2026"]
                for rows in ((old, new), (new, old)):
                    with self.subTest(rows=rows):
                        self.assertEqual(self._parse(*rows), [(base, 1, "Under Review")])

    def test_latest_of_several_revisions_wins(self):
        rows = [
            ["26-TIE-0001.R2", self.TITLE, "Awaiting Admin Processing", "20-Dec-2026"],
            ["26-TIE-0001.R1", self.TITLE, "Minor Revision (01-Dec-2026)", "20-Nov-2026"],
            ["26-TIE-0001", self.TITLE, "Major Revision (01-Nov-2026)", "02-Oct-2026"],
        ]
        for order in (rows, rows[::-1]):
            self.assertEqual(self._parse(*order), [("26-TIE-0001", 2, "Awaiting Admin Processing")])

    def test_unsubmitted_revision_does_not_hide_the_decision(self):
        old = ["26-TIE-0001", self.TITLE, "Major Revision (01-Nov-2026)", "02-Oct-2026"]
        draft = ["26-TIE-0001.R1", self.TITLE, "Draft", "20-Nov-2026"]
        for rows in ((old, draft), (draft, old)):
            self.assertEqual(self._parse(*rows), [("26-TIE-0001", 0, "Major Revision (01-Nov-2026)")])


class FakeField:
    def __init__(self, shown):
        self.shown = shown

    def is_displayed(self):
        if self.shown is None:
            raise StaleElementReferenceException()
        return self.shown


class LoginFieldTests(unittest.TestCase):
    def find(self, *rounds, timeout=5):
        """`rounds` are {selector: [field]} for each look at the page."""
        looks = iter(rounds)
        monitor = JournalMonitor.__new__(JournalMonitor)
        page = {}

        class Driver:
            def find_elements(self, _by, selector):
                if selector == "first":
                    page.clear()
                    page.update(next(looks))
                return page.get(selector, [])

        monitor.driver = Driver()
        with patch("monitor.time.sleep"):
            return monitor._find_first([(By.ID, "first"), (By.ID, "second")], timeout=timeout)

    def test_the_first_name_the_site_uses_is_found_at_once(self):
        field = FakeField(True)
        self.assertIs(self.find({"second": [field]}), field)
        self.assertIs(self.find({"first": [field], "second": [FakeField(True)]}), field)

    def test_a_field_nobody_can_see_is_not_typed_into(self):
        field = FakeField(True)
        self.assertIs(self.find({"first": [FakeField(False)], "second": [field]}), field)

    def test_a_page_that_is_still_being_drawn_is_looked_at_again(self):
        field = FakeField(True)
        self.assertIs(self.find({}, {"first": [FakeField(None)]}, {"second": [field]}), field)

    def test_without_a_field_it_gives_up(self):
        with self.assertRaises(TimeoutException):
            self.find({"first": [FakeField(False)]}, timeout=0)


class ChallengeDetectionTests(unittest.TestCase):
    def _monitor_with_title(self, title):
        class TitleDriver:
            def __init__(self, value):
                self.title = value

        monitor = JournalMonitor.__new__(JournalMonitor)
        monitor.driver = TitleDriver(title)
        return monitor

    def test_cloudflare_interstitial_is_recognised(self):
        self.assertTrue(self._monitor_with_title("Just a moment...")._page_looks_like_challenge())
        self.assertTrue(self._monitor_with_title("Attention Required! | Cloudflare")._page_looks_like_challenge())
        self.assertTrue(self._monitor_with_title("Checking your browser before accessing")._page_looks_like_challenge())

    def test_real_portal_page_is_not_a_challenge(self):
        monitor = self._monitor_with_title("ScholarOne Manuscripts")
        self.assertFalse(monitor._page_looks_like_challenge())
        self.assertTrue(monitor._wait_out_challenge("IEEE"))

    def test_challenge_that_never_clears_reports_false(self):
        from config import Config

        monitor = self._monitor_with_title("Just a moment...")
        original = Config.CHALLENGE_WAIT_SECONDS
        Config.CHALLENGE_WAIT_SECONDS = 0
        try:
            self.assertFalse(monitor._wait_out_challenge("IEEE"))
        finally:
            Config.CHALLENGE_WAIT_SECONDS = original


if __name__ == "__main__":
    unittest.main()