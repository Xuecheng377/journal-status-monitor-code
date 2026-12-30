"""Says so when the timer has gone silent.

Every other fault ends in a mail or a red run, but both need a run. When the
Cloudflare Worker's token expires there is none, and silence looks like "nothing
has changed". So once a day GitHub's own schedule runs this, independent of the
Worker, and it asks when the Worker last started a check.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

from clock import BEIJING
from notification import EmailNotifier

API = "https://api.github.com"
# What the Worker does without a saved schedule (cloudflare-scheduler/worker.js).
STANDARD_HOURS = [0, 4, 8, 12, 16, 20]
# The run's title names its window; see run-name in monitor.yml.
WINDOW = re.compile(r"window=\d{4}-\d{2}-\d{2}T\d{2}\b")
# GitHub may leave out one of these daily runs, so the first mail has a second day.
FIRST_DAYS = 2
REPEAT_DAYS = 7


def patience(schedule: str | None) -> timedelta:
    """How long the timer may be silent; the extension says the same (schedule.js)."""
    try:
        hours = sorted({hour for hour in json.loads(schedule or "")["hours"] if hour in range(24)})
    except (ValueError, TypeError, KeyError):
        hours = []
    hours = hours or STANDARD_HOURS
    gaps = [after - hour for hour, after in zip(hours, [*hours[1:], hours[0] + 24])]
    return timedelta(hours=max(12, 2 * max(gaps) + 1))


def silence(runs: list[dict], limit: timedelta, now: datetime) -> str:
    """The mail's text, or "" when all is well, already said, or no timer was ever used."""
    started = [
        datetime.strptime(run["created_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        for run in runs
        if WINDOW.search(str(run.get("display_title") or ""))
    ]
    if not started:
        return ""
    last = max(started)
    late = now - last - limit
    if late < timedelta() or (late.days >= FIRST_DAYS and late.days % REPEAT_DAYS):
        return ""
    hours = int((now - last).total_seconds() // 3600)
    return (
        f"定时检查已经停了 {hours} 小时，上一次是北京时间 {last.astimezone(BEIJING):%Y-%m-%d %H:%M}。"
        "最常见的原因是 Cloudflare 定时器用的 GitHub Token 过期了：在 GitHub 重新生成后，"
        "到 cloudflare-scheduler 目录运行 wrangler secret put GITHUB_TOKEN。"
        "如果是你自己停的，在 GitHub 的 Actions 页面停用 Journal Status Monitor，就不会再收到这封邮件。"
    )


def _get(path: str, token: str) -> dict:
    request = urllib.request.Request(API + path, headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "journal-status-monitor",
    })
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    workflow = f"/repos/{os.environ['GITHUB_REPOSITORY']}/actions/workflows/monitor.yml"
    token = os.environ["GH_TOKEN"]
    if _get(workflow, token)["state"] != "active":
        print("The monitor is switched off on purpose.")
        return 0
    runs = _get(f"{workflow}/runs?per_page=100", token)["workflow_runs"]
    problem = silence(runs, patience(os.environ.get("CHECK_SCHEDULE")), datetime.now(timezone.utc))
    print(problem or "Nothing to report.")
    # Red if the mail could not leave: then GitHub writes to the owner instead.
    return 0 if not problem or EmailNotifier().send_failure_alert([problem]) else 1


if __name__ == "__main__":
    sys.exit(main())
