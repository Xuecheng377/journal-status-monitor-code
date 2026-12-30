#!/usr/bin/env python3
"""Sign in once with one configured account and say how far it got.

    python tools/check_login.py            the first account
    python tools/check_login.py "IEEE#2"   another one, named as in the mails

It runs the monitor's own code, with the environment variables of .env.example,
so what works here works there. Nothing is stored and no mail is sent. HEADLESS=false
shows the browser. Pages of a failed sign-in are kept in debug/.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config import Config  # noqa: E402
from monitor import JournalMonitor  # noqa: E402


def main() -> int:
    accounts = {account.name.lower(): account for account in Config.configured_platforms()}
    wanted = sys.argv[1].lower() if len(sys.argv) > 1 else next(iter(accounts), "")
    if wanted not in accounts:
        print(f"没有这个账号。已配置：{'、'.join(account.name for account in accounts.values()) or '无'}")
        return 2
    account = accounts[wanted]
    problem = Config.url_problem(account.url)
    if problem:
        print(f"{account.name} 的网址不能用：{problem}")
        return 2
    # One try: every wrong password brings the account closer to a lock.
    Config.ACCOUNT_RETRIES = 0
    Config.configured_platforms = classmethod(lambda cls: [account])
    manuscripts, problems = JournalMonitor().collect_manuscripts()
    for item in manuscripts:
        print(f"{item['id']}  {item['status']}")
    print("\n".join(problems) or f"{account.name} 登录成功，读到 {len(manuscripts)} 篇稿件。")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
