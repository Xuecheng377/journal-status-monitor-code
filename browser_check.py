"""Has the browser extension just seen what this run would see?

While a browser is open, the extension checks the same accounts itself and
leaves a note in the repository variable BROWSER_CHECK (handover.js):

    {"every": 2, "marks": {hash(site|email): [seconds, hash(papers)]}}

A run may be skipped only if every account was checked recently and shows
exactly the statuses that are already stored. Anything new or different means
the run goes ahead, because only the monitor sends the mail.
"""
from __future__ import annotations

import hashlib
import json
from typing import Dict, Iterable
from urllib.parse import urlsplit

from config import PlatformAccount

# One missed look is fine; an older note says nothing about now.
SLACK_SECONDS = 15 * 60
LONGEST_SECONDS = 4 * 60 * 60 + SLACK_SECONDS


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def site_of(url: object) -> str:
    parts = urlsplit(str(url or ""))
    path = [part for part in parts.path.split("/") if part]
    return f"{parts.hostname or ''}/{path[0] if path else ''}".lower()


def papers_text(records: Dict, site: str) -> str:
    return "\n".join(
        sorted(
            f"{str(record.get('id') or '').lower()}|{record.get('status')}"
            for record in records.values()
            if isinstance(record, dict) and not record.get("archived") and site_of(record.get("url")) == site
        )
    )


def minutes_since_same_result(accounts: Iterable[PlatformAccount], records: Dict, note: str | None, now: float) -> int | None:
    """Age of the browser's check in minutes, or None when this run is needed."""
    try:
        data = json.loads(note or "")
        marks = data["marks"]
        limit = min(float(data["every"]) * 3600 + SLACK_SECONDS, LONGEST_SECONDS)
        ages = []
        for account in accounts:
            site = site_of(account.url)
            checked_at, papers = marks[digest(f"{site}|{str(account.email).strip().lower()}")]
            age = now - float(checked_at)
            # A clock that runs ahead must not keep the monitor quiet.
            if not -SLACK_SECONDS <= age <= limit or papers != digest(papers_text(records, site)):
                return None
            ages.append(max(age, 0))
        return int(max(ages) // 60) if ages else None
    except (ValueError, TypeError, KeyError, AttributeError):
        return None
