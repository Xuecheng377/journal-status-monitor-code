"""Group the many portal wordings into a handful of stages.

The stage is a reading aid: it is stored next to the portal's own wording and
never replaces it, and nothing is archived or notified because of it.
"""
from __future__ import annotations

import re

from config import UNKNOWN_STATUS_TOKENS, normalize_status

STAGE_LABELS = {
    "draft": "未提交",
    "submitted": "已投稿",
    "editor": "编辑处理",
    "review": "审稿中",
    "decision": "待决定",
    "revision": "需修改",
    "accepted": "已录用",
    "rejected": "已拒稿",
    "withdrawn": "已撤稿",
    "transferred": "已转投",
    "other": "其他",
}

# First match wins, so the order carries meaning: outcomes before the steps that
# lead to them, and "accept" with a condition before a plain "accept".
_RULES = tuple(
    (stage, re.compile(pattern))
    for stage, pattern in (
        # Owner rule, same as archiving: "reject" always means rejected.
        ("rejected", r"reject|declined to publish|\bnot accepted"),
        ("draft", r"\b(?:draft|unsubmitted|incomplete)\b"),
        ("withdrawn", r"\bwithdr(?:awn|ew|awal)"),
        ("transferred", r"\btransferred\b|\btransfer completed?\b"),
        ("submitted", r"\brevis(?:ion|ed manuscript)\b.{0,20}\b(?:submitted|received)\b"),
        ("other", r"\bnot yet accepted"),
        ("review", r"\b(?:reviewers?|referees?|invitations?)\b.{0,20}\baccept|\baccepted (?:for (?:peer )?|to )review"),
        (
            "revision",
            r"\baccept.*(?:\brevisions?\b|(?<!without )\b(?:minor|major|with) changes?\b|\bcorrections?\b"
            r"|\bsubject to\b|\bpending\b)|\b(?:conditional|provisional)(?:ly)? accept",
        ),
        ("accepted", r"\baccept|\bpublish(?:ed|er)\b|\bproduction\b|\bin press\b|\bcopy-?editing\b|\bonline\b"),
        ("revision", r"\brevise\b|\brevisions?\b|\b(?:returned|sent back) to (?:the )?authors?\b"),
        # Reviews are in, or somebody is weighing them.
        ("decision", r"\bdecision\b|\brecommendation\b|\breviews? completed?\b"),
        # Looking for reviewers is still editor work; so is the editor's own look.
        ("editor", r"\breviewer (?:assignment|selection|invitation)\b|\b(?:editor(?:ial)?|initial|internal) review\b"),
        ("review", r"\breview|\breferee"),
        ("editor", r"\beditor|\b(?:ae|eic|ade|se)\b|\bassignment\b|\b(?:consideration|evaluation|assessment)\b"),
        ("submitted", r"\bsubmitted\b|\breceived\b|\badmin|\bprocessing\b|\bcheck(?:list)?\b|\bscreening\b"),
    )
)


def stage_of(status: object) -> str:
    text = normalize_status(status)
    if text in UNKNOWN_STATUS_TOKENS:
        return "other"
    for stage, pattern in _RULES:
        if pattern.search(text):
            return stage
    return "other"


def stage_label(status: object) -> str:
    return STAGE_LABELS[stage_of(status)]
