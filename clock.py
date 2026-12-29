"""The one place that knows about time zones.

Stored times are UTC without saying so ("2026-12-28 10:53:41"), which is what
the GitHub runner has always written. People read Beijing time, so every time
shown to them goes through here first.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

BEIJING = timezone(timedelta(hours=8))
STAMP = "%Y-%m-%d %H:%M:%S"


def utc_now() -> datetime:
    """Now in UTC, without an offset, to compare with stored times."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def utc_stamp() -> str:
    """Now, in the form that is stored."""
    return utc_now().strftime(STAMP)


def beijing_stamp() -> str:
    """Now, in the form that is shown."""
    return datetime.now(BEIJING).strftime(STAMP)


def beijing_today() -> str:
    return datetime.now(BEIJING).strftime("%Y-%m-%d")


def shown(stored: object) -> str:
    """A stored time as Beijing time. Anything that is not one is left alone."""
    text = str(stored or "")
    try:
        moment = datetime.strptime(text, STAMP)
    except ValueError:
        return text
    return moment.replace(tzinfo=timezone.utc).astimezone(BEIJING).strftime(STAMP)
