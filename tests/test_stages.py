"""Every wording that has shown up so far, and the stage it belongs to."""
import unittest

from config import Config
from stages import STAGE_LABELS, stage_label, stage_of

EXPECTED = {
    "draft": ["Draft", "Unsubmitted", "Incomplete"],
    "submitted": [
        "Submitted",
        "Submitted (02-Dec-2026)",
        "Awaiting Admin Processing",
        "Awaiting Admin. Checklist",
        "a revision has been submitted",
        "Revision Received",
        "Technical Check",
    ],
    "editor": [
        "With Editor",
        "Awaiting AE Assignment",
        "Awaiting EIC Assignment",
        "Pending Editor Assignment",
        "Awaiting Reviewer Assignment",
        "Awaiting Reviewer Selection",
        "Editor Review In Progress",
        "Under Consideration",
    ],
    "review": [
        "Under Review",
        "Under Review (01-Dec-2026)",
        "Awaiting Reviewer Scores",
        "Awaiting Referee Reports",
        "Reviewer Invitation Accepted",
        "Accepted for Peer Review",
    ],
    "decision": [
        "Required Reviews Completed",
        "Awaiting AE Recommendation",
        "Awaiting EIC Decision",
        "Decision in Process",
    ],
    "revision": [
        "Major Revision (18-Nov-2026)",
        "Minor Revisions",
        "Revise and Resubmit",
        "Accept with Minor Revisions",
        "Accept with Minor Changes",
        "Accept Subject to Minor Corrections",
        "Conditionally Accepted",
        "Sent Back to Author",
    ],
    "accepted": [
        "Accept (27-Mar-2026)",
        "Accepted for publication",
        "Accept Without Changes",
        "Unconditional Accept",
        "In Production",
        "In Press",
        "Published Online",
    ],
    "rejected": [
        "Reject",
        "Immediate Reject",
        "Reject and Resubmit",
        "Reject with Possibility for Resubmission (16-Jul-2026)",
        "Declined to Publish",
    ],
    "withdrawn": ["Withdrawn"],
    "transferred": ["Transferred"],
    "other": ["Zebra Stage", "Unknown", "", None, "Completed", "Not Yet Accepted"],
}


class StageTests(unittest.TestCase):
    def test_wordings_are_grouped(self):
        for stage, statuses in EXPECTED.items():
            for status in statuses:
                with self.subTest(status=status):
                    self.assertEqual(stage_of(status), stage)

    def test_every_stage_has_a_label_and_a_case(self):
        self.assertEqual(set(EXPECTED), set(STAGE_LABELS))
        self.assertEqual(stage_label("Under Review"), "审稿中")

    def test_an_archived_wording_is_never_shown_as_ongoing(self):
        ongoing = {"draft", "submitted", "editor", "review", "decision", "revision"}
        for statuses in EXPECTED.values():
            for status in statuses:
                with self.subTest(status=status):
                    if Config.is_terminal_status(status):
                        self.assertNotIn(stage_of(status), ongoing)


if __name__ == "__main__":
    unittest.main()
