"""Persistent manuscript storage, change detection and de-duplication."""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Dict, Iterable, List

from browser_check import site_of
from clock import beijing_today, utc_now, utc_stamp
from config import Config, is_unknown_status
from stages import stage_of

# Fields that are bookkeeping only. A run that changes nothing but these is
# "idle": it still updates the file, but it must not create a commit.
VOLATILE_FIELDS = {"last_checked"}

# Status changes kept per manuscript; far more than one paper ever goes through.
HISTORY_LIMIT = 60

# How long a paper may be gone from the list before the owner is told. One look
# at a list that was still loading is no reason for a mail.
MISSING_NOTICE_HOURS = 24


@dataclass
class PlanResult:
    """Outcome of comparing a fresh fetch against the stored state.

    Nothing is written until :meth:`ManuscriptStorage.apply` is called, which
    lets the caller send notifications first and retry on the next run when the
    notification could not be delivered.
    """

    changes: List[Dict] = field(default_factory=list)
    manuscripts: Dict = field(default_factory=dict)
    meaningful: bool = False
    fetched: int = 0
    stale: List[str] = field(default_factory=list)

    @property
    def has_changes(self) -> bool:
        return bool(self.changes)


class ManuscriptStorage:
    def __init__(self, data_file: str):
        self.data_file = data_file
        self._ensure_data_dir()

    # ------------------------------------------------------------------ files
    def _ensure_data_dir(self) -> None:
        data_dir = os.path.dirname(self.data_file)
        if data_dir:
            os.makedirs(data_dir, exist_ok=True)

    def load_manuscripts(self) -> Dict:
        if not os.path.exists(self.data_file):
            return {}
        try:
            with open(self.data_file, "r", encoding="utf-8") as file:
                data = json.load(file)
            return data if isinstance(data, dict) else {}
        except Exception as exc:
            print(f"Failed to read data file: {exc}")
            return {}

    def baseline_problem(self) -> str:
        """Why the saved snapshot cannot be trusted as a diff baseline.

        A missing or unreadable file silently degrades into "no manuscripts yet",
        which turns every fetched manuscript into a brand-new one. Callers that
        must not send that mail ask here first.
        """
        if not os.path.exists(self.data_file):
            return f"{self.data_file} does not exist"
        try:
            with open(self.data_file, "r", encoding="utf-8") as file:
                data = json.load(file)
        except Exception as exc:
            return f"{self.data_file} is unreadable ({exc})"
        if not isinstance(data, dict):
            return f"{self.data_file} is not a JSON object"
        return ""

    def save_manuscripts(self, manuscripts: Dict) -> None:
        cleaned = self._merge_duplicate_records(manuscripts)
        tmp_file = f"{self.data_file}.tmp"
        with open(tmp_file, "w", encoding="utf-8") as file:
            json.dump(cleaned, file, ensure_ascii=False, indent=2, sort_keys=True)
            file.write("\n")
        os.replace(tmp_file, self.data_file)
        print(f"Saved manuscript data to {self.data_file}")

    def _meta_file(self) -> str:
        root, ext = os.path.splitext(self.data_file)
        return f"{root}.meta{ext or '.json'}"

    def load_meta(self) -> Dict:
        meta_file = self._meta_file()
        if not os.path.exists(meta_file):
            return {}
        try:
            with open(meta_file, "r", encoding="utf-8") as file:
                data = json.load(file)
            return data if isinstance(data, dict) else {}
        except Exception as exc:
            print(f"Failed to read meta file: {exc}")
            return {}

    def save_meta(self, meta: Dict) -> None:
        meta_file = self._meta_file()
        tmp_file = f"{meta_file}.tmp"
        with open(tmp_file, "w", encoding="utf-8") as file:
            json.dump(meta, file, ensure_ascii=False, indent=2, sort_keys=True)
            file.write("\n")
        os.replace(tmp_file, meta_file)
        print(f"Saved monitor meta to {meta_file}")

    def daily_report_already_sent(self, today: str | None = None) -> bool:
        today = today or beijing_today()
        return self.load_meta().get("last_daily_report_date") == today

    def mark_daily_report_sent(self, today: str | None = None) -> None:
        today = today or beijing_today()
        meta = self.load_meta()
        meta["last_daily_report_date"] = today
        meta["last_daily_report_sent_at"] = utc_stamp()
        self.save_meta(meta)

    # -------------------------------------------------------------- identities
    @staticmethod
    def _status_score(value: object) -> int:
        text = str(value or "").lower()
        if any(keyword in text for keyword in ("accept", "accepted", "published")):
            return 100
        if any(keyword in text for keyword in ("reject", "rejected", "withdrawn")):
            return 90
        if "decision" in text:
            return 70
        if "revision" in text:
            return 50
        if "review" in text:
            return 40
        if "submitted" in text:
            return 30
        return 0

    @staticmethod
    def _looks_like_date_token(value: object) -> bool:
        text = str(value or "").strip().lower()
        months = r"jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec"
        patterns = [
            rf"(?:{months})[-_ ]?\d{{2,4}}",
            rf"\d{{1,2}}[-_ ](?:{months})[-_ ]\d{{2,4}}",
            r"\d{4}[-_/]\d{1,2}[-_/]\d{1,2}",
        ]
        return any(re.fullmatch(pattern, text) for pattern in patterns)

    @staticmethod
    def _id_quality(value: object) -> int:
        text = str(value or "").strip()
        if not text:
            return 0
        if ManuscriptStorage._looks_like_date_token(text):
            return -10
        if re.search(r"[A-Za-z]", text) and re.search(r"\d", text):
            return 10
        if re.search(r"\d", text):
            return 5
        return 1

    @staticmethod
    def _strip_trailing_status_from_title(value: object) -> str:
        text = re.sub(r"\s+", " ", str(value or "")).strip()
        while True:
            match = re.search(r"\s+(\((?:[^()]|\([^()]*\))*\))\s*$", text)
            if not match:
                break
            suffix = match.group(1)
            if ManuscriptStorage._status_score(suffix) <= 0:
                break
            text = text[: match.start()].strip()
        return text

    @staticmethod
    def _identity_title(value: object) -> str:
        title = ManuscriptStorage._strip_trailing_status_from_title(value)
        title = re.sub(r"\s+", " ", title).strip().lower()
        title = re.sub(r"[^\w\s:;-]", "", title)
        return re.sub(r"\s+", " ", title).strip()

    @staticmethod
    def _display_title(value: object) -> str:
        return (
            ManuscriptStorage._strip_trailing_status_from_title(value)
            or str(value or "").strip()
            or "Untitled"
        )

    @staticmethod
    def _source(value: object) -> str:
        return str(value or "unknown").strip() or "unknown"

    @staticmethod
    def has_number(manuscript_id: object, title: object) -> bool:
        """False when the row had no manuscript number and carries its title instead."""
        if ManuscriptStorage._id_quality(manuscript_id) < 5:
            return False
        name = ManuscriptStorage._identity_title(manuscript_id)
        return not ManuscriptStorage._identity_title(title).startswith(name)

    @staticmethod
    def _record_key(record: Dict) -> str:
        """Stable key: manuscript id first, title only as a fallback.

        Keying on the title alone duplicated a record whenever the title gained a
        suffix (for example "(Revised)"), which then produced a fresh
        "first seen" notification and a 30 day ghost in the daily report.
        """
        source = ManuscriptStorage._source(record.get("source"))
        manuscript_id = str(record.get("id", "")).strip()
        if ManuscriptStorage.has_number(manuscript_id, record.get("title")):
            return f"{source}:id:{manuscript_id.lower()}"
        identity = ManuscriptStorage._identity_title(record.get("title"))
        return f"{source}:title:{identity or manuscript_id or 'unknown'}"

    def _build_index(self, data: Dict) -> tuple[Dict, Dict]:
        """Keys by (source, number), and by paper: same source, site and title."""
        index: tuple[Dict, Dict] = ({}, {})
        for key, record in data.items():
            if isinstance(record, dict):
                self._index(index, key, record)
        return index

    def _index(self, index: tuple[Dict, Dict], key: str, record: Dict) -> None:
        by_id, by_paper = index
        manuscript_id = str(record.get("id", "")).strip()
        if manuscript_id:
            by_id.setdefault((self._source(record.get("source")).lower(), manuscript_id.lower()), key)
        paper = self._paper_of(record)
        if paper and key not in by_paper.setdefault(paper, []):
            by_paper[paper].append(key)

    @staticmethod
    def _paper_of(record: Dict) -> tuple[str, str, str] | None:
        identity = ManuscriptStorage._identity_title(record.get("title"))
        return (ManuscriptStorage._source(record.get("source")).lower(), site_of(record.get("url")), identity) if identity else None

    def _find_record(self, manuscript: Dict, updated: Dict, index: tuple[Dict, Dict], touched: set) -> tuple[str | None, bool]:
        """(key of the stored record this row belongs to, may the row be ignored).

        A number is authoritative: 26-TIE-0002 is a new submission even though
        the title is that of the rejected 26-TIE-0001. The title only decides
        while one side has no number, because the portal has not given one yet or
        did not show it.
        """
        by_id, by_paper = index
        manuscript_id = str(manuscript.get("id", "")).strip()
        title = manuscript.get("title")
        status = str(manuscript.get("status", "")).strip()
        known = by_id.get((self._source(manuscript.get("source")).lower(), manuscript_id.lower())) if manuscript_id else None
        if known in updated:
            return known, False

        paper = self._paper_of(manuscript)
        same = {key: updated[key] for key in by_paper.get(paper, []) if key in updated}
        numbered = {key for key, record in same.items() if self.has_number(record.get("id"), record.get("title"))}
        if self.has_number(manuscript_id, title):
            # The paper that was waiting for its number. A draft was never
            # announced, so its first number is still news.
            waiting = [
                key for key, record in same.items()
                if key not in numbered and key not in touched and not record.get("archived")
                and not self._is_silent_first_seen_status(record.get("status"))
            ]
            return (waiting[0] if waiting else None), False

        nameless = [key for key in same if key not in numbered]
        if nameless:
            return nameless[0], False
        ongoing = [key for key in numbered if not same[key].get("archived")]
        ended = [key for key in numbered if status in (same[key].get("status"), same[key].get("last_seen_status"))]
        for keys in (ongoing, ended):
            free = [key for key in keys if key not in touched]
            if keys:
                # When the row with the number is on the page too, that one counts.
                return (max(free), False) if free else (None, True)
        # A draft next to an ended paper: nothing to tell until it is submitted.
        return None, bool(numbered) and self._is_silent_first_seen_status(status)

    # ----------------------------------------------------------------- records
    @staticmethod
    def _prefer_record(existing: Dict, candidate: Dict) -> Dict:
        def weight(record: Dict) -> tuple:
            # The later look knows better; the status only decides between equals.
            checked = ManuscriptStorage._parse_time(record.get("last_checked")) or datetime.min
            return checked, ManuscriptStorage._status_score(record.get("status"))

        chosen, other = (candidate, existing) if weight(candidate) > weight(existing) else (existing, candidate)
        chosen = chosen.copy()
        def number(record: Dict) -> tuple:
            named = ManuscriptStorage.has_number(record.get("id"), record.get("title"))
            return named, ManuscriptStorage._id_quality(record.get("id"))

        if number(other) > number(chosen):
            chosen["id"] = other.get("id", "")
        chosen["title"] = ManuscriptStorage._display_title(chosen.get("title"))
        if existing.get("first_seen") and candidate.get("first_seen"):
            chosen["first_seen"] = min(str(existing.get("first_seen")), str(candidate.get("first_seen")))
        suppressed = bool(existing.get("archive_suppressed") or candidate.get("archive_suppressed"))
        if suppressed:
            chosen["archive_suppressed"] = True
            for source_record in (existing, candidate):
                if source_record.get("suppress_until_status"):
                    chosen["suppress_until_status"] = source_record["suppress_until_status"]
        status_unchanged = str(chosen.get("suppress_until_status") or "") == str(chosen.get("status") or "")
        if not (suppressed and status_unchanged) and (
            existing.get("archived") or candidate.get("archived") or Config.is_terminal_status(chosen.get("status"))
        ):
            chosen["archived"] = True
            chosen.setdefault(
                "archived_at",
                existing.get("archived_at") or candidate.get("archived_at") or chosen.get("last_checked"),
            )
            chosen.setdefault("archive_reason", "terminal_status")
        history = max(existing.get("history") or [], candidate.get("history") or [], key=len)
        if history:
            chosen["history"] = history
        submitted_at = existing.get("submitted_at") or candidate.get("submitted_at")
        if submitted_at:
            chosen["submitted_at"] = submitted_at
        return chosen

    def _merge_duplicate_records(self, manuscripts: Dict) -> Dict:
        merged: Dict = {}
        for _key, data in manuscripts.items():
            if not isinstance(data, dict):
                continue
            normalized = data.copy()
            normalized["title"] = self._display_title(normalized.get("title"))
            merged_key = self._record_key(normalized)
            if merged_key in merged:
                merged[merged_key] = self._prefer_record(merged[merged_key], normalized)
            else:
                merged[merged_key] = normalized

        # A record without a number would otherwise linger as a phantom twin of the
        # numbered record of the same paper and show up twice in the weekly report.
        # One that is ongoing while the other has ended is no twin: that is the
        # next submission, still waiting for its number.
        twins: Dict[tuple[str, str, str], List[str]] = {}
        for key, record in merged.items():
            paper = self._paper_of(record)
            if paper and self.has_number(record.get("id"), record.get("title")):
                twins.setdefault(paper, []).append(key)
        for key, record in list(merged.items()):
            same = twins.get(self._paper_of(record), [])
            if not same or key in same:
                continue
            twin = next((one for one in same if bool(merged[one].get("archived")) == bool(record.get("archived"))), None)
            if twin:
                merged[twin] = self._prefer_record(merged[twin], record)
                merged.pop(key)
            elif not record.get("archived") and self._is_silent_first_seen_status(record.get("status")):
                merged.pop(key)
        return merged

    @staticmethod
    def _parse_time(value: str | None) -> datetime | None:
        if not value:
            return None
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                return datetime.strptime(value, fmt)
            except ValueError:
                continue
        return None

    def _note_missing(self, records: Dict, touched: set, sites: set, now: str) -> tuple[Dict, List[Dict]]:
        """Ongoing papers that are gone from a list that was read: (records, mails).

        The time counts from the first look without the paper. `last_checked`
        cannot say that: the file is only committed when something changes, so
        after a quiet month it is a month old for every paper, and one failed
        sign-in would have thrown them all away.
        """
        kept: Dict = {}
        changes: List[Dict] = []
        moment = self._parse_time(now)
        for key, record in records.items():
            if not isinstance(record, dict) or key in touched or record.get("archived") or site_of(record.get("url")) not in sites:
                kept[key] = record
                continue
            since = self._parse_time(record.get("missing_since"))
            record = kept[key] = {**record, "missing_since": record["missing_since"] if since else now}
            gone = moment - since if since else timedelta()
            label = self.describe(record.get("id"), record.get("title"))
            if gone >= timedelta(hours=MISSING_NOTICE_HOURS) and not record.get("missing_told"):
                record["missing_told"] = True
                print(f"No longer listed since {record['missing_since']}: {label}")
                if not self._is_silent_first_seen_status(record.get("status")):
                    changes.append({**self._change_item(record, record.get("title"), record.get("status"), "", now), "missing": True})
            if 0 < Config.RETENTION_DAYS <= gone.days:
                print(f"Removed after {gone.days} days off the list: {label}")
                del kept[key]
        return kept, changes

    @staticmethod
    def _first_seen_old_status() -> str:
        return "\u9996\u6b21\u8bb0\u5f55\uff08\u65e0\u5386\u53f2\u72b6\u6001\uff09"

    @staticmethod
    def _is_silent_first_seen_status(status: object) -> bool:
        text = str(status or "").strip().lower()
        if not text or is_unknown_status(text):
            return True
        return any(keyword in text for keyword in Config.FIRST_SEEN_SILENT_STATUS_KEYWORDS)

    @staticmethod
    def _notify_on_first_seen(status: object) -> bool:
        """Every new manuscript is announced, including one already decided.

        Archiving decides whether the record is still tracked, never whether the
        owner hears about it: a manuscript first seen as "Submitted" or even
        "Accept" must produce one email, otherwise it silently disappears.
        """
        if not Config.NOTIFY_ON_FIRST_SEEN:
            return False
        return not ManuscriptStorage._is_silent_first_seen_status(status)

    @staticmethod
    def _change_item(
        manuscript: Dict,
        title: str,
        old_status: object,
        new_status: str,
        changed_at: str,
        is_new: bool = False,
    ) -> Dict:
        return {
            "id": manuscript.get("id", ""),
            "title": title,
            "source": manuscript.get("source", "Unknown"),
            "old_status": old_status,
            "new_status": new_status,
            "changed_at": changed_at,
            "url": manuscript.get("url", ""),
            "is_new": is_new,
        }

    def _same_title(self, change: Dict, records: Dict) -> List[Dict]:
        """Other submissions of the same paper, latest number first.

        A resubmission gets a fresh number and is announced and tracked on its
        own; the title is what tells the owner which paper it belongs to.
        """
        def letters(title: object) -> str:
            # As in the extension: hyphens and punctuation do not matter.
            return re.sub(r"[\W_]", "", self._identity_title(title))

        identity = letters(change["title"])
        if identity in ("", "untitled"):
            return []
        source = self._source(change["source"]).lower()
        same = [
            {"id": str(record.get("id") or ""), "status": str(record.get("status") or "")}
            for record in records.values()
            if isinstance(record, dict)
            and self._source(record.get("source")).lower() == source
            and letters(record.get("title")) == identity
            and str(record.get("id") or "").lower() != str(change["id"] or "").lower()
        ]
        return sorted(same, key=lambda item: item["id"], reverse=True)

    # --------------------------------------------------------------- timeline
    def _history_entry(self, status: object, at: object, start: bool = False) -> Dict:
        """One timeline step. Unlike the other times in this file, this one says
        that it is UTC."""
        moment = self._parse_time(str(at or "")) or utc_now()
        entry = {
            "at": moment.replace(tzinfo=timezone.utc).isoformat(timespec="seconds"),
            "status": str(status or ""),
            "stage": stage_of(status),
        }
        if start:
            # Where the record begins, not when the portal entered this status.
            entry["start"] = True
        return entry

    def _with_timeline(self, record: Dict) -> Dict:
        """Stage and first timeline step, also for records older than this field."""
        history = record.get("history") or [
            self._history_entry(record.get("status"), record.get("last_checked"), start=True)
        ]
        return {**record, "stage": stage_of(record.get("status")), "history": history[-HISTORY_LIMIT:]}

    # ------------------------------------------------------------- comparison
    @staticmethod
    def _meaningful_view(data: Dict) -> Dict:
        view = {}
        for key, record in data.items():
            if not isinstance(record, dict):
                view[key] = record
                continue
            cleaned = {k: v for k, v in record.items() if k not in VOLATILE_FIELDS}
            # Absent flag and an explicit false are the same state; without this,
            # a one-off normalization would look like a real change forever.
            for flag in ("archived", "archive_suppressed", "stale"):
                if not cleaned.get(flag):
                    cleaned.pop(flag, None)
            view[key] = cleaned
        return view

    def plan(self, new_manuscripts: List[Dict], read: Iterable[str] = (), unread: Iterable[str] = ()) -> PlanResult:
        """Compare a fresh fetch with stored state without touching the disk.

        `read` are addresses whose list was read even though it was empty, and
        `unread` those that failed: there, a paper that is not found is not gone.
        """
        old_data = self.load_manuscripts()
        index = self._build_index(old_data)
        sites = {site_of(item.get("url")) for item in new_manuscripts} | set(map(site_of, read))
        sites -= set(map(site_of, unread))

        updated: Dict = {key: value for key, value in old_data.items()}
        changes: List[Dict] = []
        current_time = utc_stamp()
        stale_ids: List[str] = []
        fetched = 0
        seen: set[str] = set()
        touched: set[str] = set()

        def put(record: Dict, old_key: str | None) -> None:
            key = self._record_key(record)
            if old_key and old_key != key:
                updated.pop(old_key, None)
            updated[key] = record
            touched.add(key)
            self._index(index, key, record)

        # Rows with a number first: they decide what a row without one can be.
        for manuscript in sorted(new_manuscripts, key=lambda item: not self.has_number(item.get("id"), item.get("title"))):
            source = self._source(manuscript.get("source"))
            manuscript_id = str(manuscript.get("id", "")).strip()
            identity = self._identity_title(manuscript.get("title"))
            dedupe_key = f"{source.lower()}:{manuscript_id.lower() or identity}"
            if dedupe_key in seen:
                continue
            seen.add(dedupe_key)

            old_key, ignored = self._find_record(manuscript, updated, index, touched)
            if ignored:
                continue
            old_record = updated.get(old_key) if old_key else None
            if old_record:
                old_record = {key: value for key, value in old_record.items() if key not in ("missing_since", "missing_told")}
                if not self.has_number(manuscript_id, manuscript.get("title")) and old_record.get("id"):
                    manuscript = {**manuscript, "id": old_record["id"]}
                    manuscript_id = str(old_record["id"])

            raw_status = str(manuscript.get("status", "")).strip()
            title = self._display_title(manuscript.get("title", "Untitled"))

            if is_unknown_status(raw_status):
                # A parse miss is not a status change. Keep the last known status
                # and mark it stale instead of reporting "Under Review -> Unknown".
                if old_record:
                    record = {
                        **old_record,
                        "last_checked": current_time,
                        "stale": True,
                    }
                    put(record, old_key)
                    stale_ids.append(str(old_record.get("id", "")) or title)
                    continue
                record = {
                    "id": manuscript_id or title[:80],
                    "title": title,
                    "status": "Unknown",
                    "source": source,
                    "url": manuscript.get("url", ""),
                    "last_checked": current_time,
                    "first_seen": current_time,
                    "archived": False,
                    "stale": True,
                }
                put(record, None)
                stale_ids.append(record["id"])
                continue

            fetched += 1
            current_status = raw_status
            # A manual unarchive means "keep watching this one". The suppression
            # only holds while the status stays what it was at unarchive time, so
            # a later change is evaluated by the normal rule again.
            suppressed_until = old_record.get("suppress_until_status") if old_record else None
            archive_suppressed = bool(
                old_record
                and old_record.get("archive_suppressed")
                and str(suppressed_until or "") == current_status
            )
            now_terminal = Config.is_terminal_status(current_status) and not archive_suppressed

            if old_record and old_record.get("archived"):
                # Archived manuscripts stay archived; only the last seen status moves.
                record = {
                    **old_record,
                    "last_seen_status": current_status,
                    "last_checked": current_time,
                }
                put(record, old_key)
                continue

            history: List[Dict] = []
            if old_record:
                old_status = old_record.get("status")
                history = list(self._with_timeline(old_record)["history"])
                if str(old_status or "") != current_status:
                    history.append(self._history_entry(current_status, current_time))
                    changes.append(self._change_item(manuscript, title, old_status, current_status, current_time))
                    print(f"Status changed: {self.describe(manuscript_id, title)}: "
                          f"{self.mask(old_status)} -> {self.mask(current_status)}")
            else:
                print(f"New manuscript recorded: {self.describe(manuscript_id, title)} ({self.mask(current_status)})")
                if self._notify_on_first_seen(current_status):
                    changes.append(
                        self._change_item(
                            manuscript,
                            title,
                            self._first_seen_old_status(),
                            current_status,
                            current_time,
                            is_new=True,
                        )
                    )
                    print(f"First-seen status notification queued: {self.describe(manuscript_id, title)}")

            record = {
                "id": manuscript.get("id", ""),
                "title": title,
                "status": current_status,
                "source": source,
                "url": manuscript.get("url", ""),
                "last_checked": current_time,
                "first_seen": old_record.get("first_seen", current_time) if old_record else current_time,
                "archived": now_terminal,
            }
            if history:
                record["history"] = history
            submitted_at = manuscript.get("submitted_at") or (old_record or {}).get("submitted_at")
            if submitted_at:
                record["submitted_at"] = submitted_at
            if old_record and old_record.get("stale"):
                record.pop("stale", None)
            if archive_suppressed:
                record["archive_suppressed"] = True
                record["suppress_until_status"] = current_status
                if old_record and old_record.get("unarchived_at"):
                    record["unarchived_at"] = old_record["unarchived_at"]
            if now_terminal:
                record["archived_at"] = old_record.get("archived_at", current_time) if old_record else current_time
                record["archive_reason"] = "terminal_status"
                print(
                    f"Archived terminal manuscript: {self.describe(manuscript_id, title)} "
                    f"({self.mask(current_status)}) archived_at={record['archived_at']} "
                    f"first_seen={record['first_seen']}"
                )
            put(record, old_key)

        updated, gone = self._note_missing(updated, touched, sites, current_time)
        changes.extend(gone)
        for change in changes:
            if change["is_new"]:
                change["same_title"] = self._same_title(change, updated)

        if stale_ids:
            print(
                f"{len(stale_ids)} manuscript(s) returned no parsable status; "
                "kept their previous status and marked them stale."
            )

        merged = self._merge_duplicate_records(updated)
        cleaned = {key: self._with_timeline(record) for key, record in merged.items()}
        meaningful = self._meaningful_view(cleaned) != self._meaningful_view(
            self._merge_duplicate_records(old_data)
        )
        print(f"Processed {len(updated)} manuscript key(s), {fetched} with a parsable status.")
        return PlanResult(
            changes=changes,
            manuscripts=cleaned,
            meaningful=meaningful,
            fetched=fetched,
            stale=stale_ids,
        )

    def apply(self, result: PlanResult) -> None:
        self.save_manuscripts(result.manuscripts)

    def compare_and_update(self, new_manuscripts: List[Dict]) -> List[Dict]:
        """Backwards compatible helper: plan and persist in one step."""
        result = self.plan(new_manuscripts)
        self.apply(result)
        return result.changes

    # ------------------------------------------------------------- inspection
    @staticmethod
    def mask(value: object, keep: int = 18) -> str:
        """Shorten a status for logs. Statuses are low risk but still shorten."""
        text = str(value or "").replace("\n", " ").strip()
        if len(text) <= keep * 2:
            return text
        return f"{text[:keep]}…{text[-keep:]}"

    @staticmethod
    def describe(manuscript_id: object, title: object) -> str:
        """Log identifier that does not print the full unpublished title."""
        manuscript_id = str(manuscript_id or "").strip()
        if Config.LOG_FULL_TITLES:
            return f"{manuscript_id} {title}".strip()
        title_text = str(title or "").strip()
        digest = 0
        for char in title_text:
            digest = (digest * 31 + ord(char)) % 100000
        label = f"title#{digest:05d}"
        return f"{manuscript_id or label} ({label}, {len(title_text)} chars)" if manuscript_id else label

    def get_all_manuscripts(self, include_archived: bool = False) -> List[Dict]:
        records = list(self.load_manuscripts().values())
        if include_archived:
            return records
        return [record for record in records if not record.get("archived")]

    def unarchive(self, needle: str) -> int:
        """Clear the archived flag for records matching id or title substring."""
        needle = str(needle or "").strip().lower()
        if not needle:
            raise ValueError("unarchive needs a manuscript id or title fragment")
        data = self.load_manuscripts()
        restored = 0
        for key, record in list(data.items()):
            haystack = f"{record.get('id', '')} {record.get('title', '')}".lower()
            if needle not in haystack:
                continue
            if not record.get("archived"):
                continue
            record.pop("archived", None)
            record.pop("archived_at", None)
            record.pop("archive_reason", None)
            record["archive_suppressed"] = True
            # Only hold off auto-archiving while the status is unchanged.
            record["suppress_until_status"] = record.get("status", "")
            record["unarchived_at"] = utc_stamp()
            record["last_checked"] = record["unarchived_at"]
            data[key] = record
            restored += 1
            print(f"Unarchived {self.describe(record.get('id'), record.get('title'))}")
        if restored:
            self.save_manuscripts(data)
        return restored

    def clear_data(self) -> None:
        if os.path.exists(self.data_file):
            os.remove(self.data_file)
            print(f"Removed data file: {self.data_file}")


def iter_records(data: Dict) -> Iterable[Dict]:
    for record in data.values():
        if isinstance(record, dict):
            yield record