/**
 * Read-only status helpers for the local config UI.
 *
 * Everything here is pure: it takes the workflow runs (as returned by the GitHub
 * API) plus the schedule read from wrangler.toml and answers the three questions
 * the owner actually has - "is it running?", "when is the next check?" and "what
 * did the last one do?". Keeping it pure makes it testable without a token.
 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function toDate(value) {
  if (value instanceof Date) {
    return value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Beijing calendar day, e.g. "2026-10-21". */
function dayKey(value) {
  const date = toDate(value);
  if (!date) {
    return "";
  }
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

/** Beijing wall clock, e.g. "22:17". */
function beijingClock(value) {
  const date = toDate(value);
  if (!date) {
    return "";
  }
  return new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(11, 16);
}

/** A stored time (UTC without saying so) as Beijing time, e.g. "2026-10-01 18:00:00". */
function shownTime(stored) {
  const text = String(stored || "");
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) {
    return text;
  }
  const date = toDate(`${text.replace(" ", "T")}Z`);
  return date ? new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ") : text;
}

function beijingWeekday(value) {
  const date = toDate(value);
  if (!date) {
    return 0;
  }
  return new Date(date.getTime() + BEIJING_OFFSET_MS).getUTCDay();
}

function parseHours(raw) {
  const text = Array.isArray(raw) ? raw.join(",") : String(raw ?? "");
  return text
    .split(",")
    .map((item) => Number.parseInt(item.trim(), 10))
    .filter((hour) => Number.isInteger(hour) && hour >= 0 && hour <= 23);
}

function parseMinute(raw, fallback = 17) {
  const minute = Number.parseInt(String(raw ?? ""), 10);
  return Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : fallback;
}

/** Every scheduled wake-up for one Beijing day, as "HH:MM" strings. */
function plannedWindows(schedule = {}, day) {
  const hours = parseHours(schedule.NORMAL_HOURS ?? "0,4,8,12,16,20");
  const weeklyMinute = parseMinute(schedule.WINDOW_MINUTE);
  const normalMinute = parseMinute(schedule.NORMAL_MINUTE, weeklyMinute);
  const weeklyDay = Number.parseInt(String(schedule.WEEKLY_REPORT_DAY ?? 1), 10);
  const weeklyHour = Number.parseInt(String(schedule.DAILY_REPORT_HOUR ?? 8), 10);
  // One window per hour. The weekly report may share an hour with a normal
  // check: that window is the weekly one, at the weekly minute.
  const windows = new Map(hours.map((hour) => [hour, normalMinute]));
  if (beijingWeekday(day) === weeklyDay && Number.isInteger(weeklyHour)) {
    windows.set(weeklyHour, weeklyMinute);
  }
  return Array.from(windows)
    .sort(([left], [right]) => left - right)
    .map(([hour, minute]) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
}

function nextPlannedRun(schedule, now = new Date()) {
  const current = toDate(now) || new Date();
  const today = dayKey(current);
  const clock = beijingClock(current);
  for (const window of plannedWindows(schedule, current)) {
    if (window > clock) {
      return { label: `今天 ${window}`, clock: window, day: today };
    }
  }
  const tomorrow = new Date(current.getTime() + 24 * 60 * 60 * 1000);
  const first = plannedWindows(schedule, tomorrow)[0];
  return first ? { label: `明天 ${first}`, clock: first, day: dayKey(tomorrow) } : null;
}

function normalizeRun(run) {
  const title = String(run.title ?? run.display_title ?? "");
  return {
    id: run.id,
    number: run.number ?? run.run_number,
    title,
    status: String(run.status ?? ""),
    conclusion: run.conclusion ?? null,
    createdAt: run.createdAt ?? run.created_at,
    url: run.url ?? run.html_url,
    manual: /window=manual/i.test(title),
  };
}

function missingToday(schedule, runs, now = new Date()) {
  const current = toDate(now) || new Date();
  const clock = beijingClock(current);
  const windows = plannedWindows(schedule, current);
  const due = windows.filter((window) => window <= clock);
  const today = dayKey(current);
  // Count covered windows, not raw runs: manual runs, fallback wake-ups and
  // duplicate dispatches must not make a skipped window look like it ran.
  // A window only counts as done when a run for it succeeded. Counting any
  // completed run made a failed check look like a covered window, so `missing`
  // was always zero.
  const succeeded = new Set();
  const failedWindows = new Set();
  for (const run of runs) {
    if (dayKey(run.createdAt) !== today || run.status !== "completed") {
      continue;
    }
    const match = /window=(\d{4}-\d{2}-\d{2})T(\d{2})/.exec(String(run.title ?? ""));
    if (!match) {
      continue;
    }
    const hour = match[2];
    if (run.conclusion === "success") {
      succeeded.add(hour);
    } else if (!run.manual) {
      // Fallback wake-ups retry the same window, so count windows, not runs.
      failedWindows.add(hour);
    }
  }
  // A window that failed still counts as "not done": the user needs to see both
  // that it ran and that it did not succeed.
  const done = due.filter((window) => succeeded.has(window.slice(0, 2))).length;
  const failed = due.filter((window) => failedWindows.has(window.slice(0, 2))).length;
  const missing = Math.max(due.length - done, 0);
  return { due: due.length, planned: windows.length, done, failed, missing };
}

function deriveHealth({ runs = [], schedule = {}, now = new Date() } = {}) {
  const normalized = runs.map(normalizeRun);
  const next = nextPlannedRun(schedule, now);
  const counts = missingToday(schedule, normalized, now);
  const lastRun = normalized[0] || null;
  let consecutiveFailures = 0;
  for (const run of normalized) {
    if (run.status !== "completed") {
      break;
    }
    if (run.conclusion === "success") {
      break;
    }
    consecutiveFailures += 1;
  }
  const lastSuccess = normalized.find((run) => run.conclusion === "success") || null;
  const base = { runs: normalized, lastRun, lastSuccess, next, ...counts };

  if (!lastRun) {
    return {
      ...base,
      state: "error",
      headline: "还没有任何运行记录，监控可能从未触发",
      consecutiveFailures: 0,
    };
  }
  if (lastRun.status !== "completed") {
    return {
      ...base,
      state: "warn",
      headline: `正在运行中（${lastRun.manual ? "手动" : "自动"}，${beijingClock(lastRun.createdAt)} 开始）`,
      consecutiveFailures,
    };
  }
  if (lastRun.conclusion !== "success") {
    const streak = consecutiveFailures > 1 ? `，已连续 ${consecutiveFailures} 次` : "";
    return {
      ...base,
      state: "error",
      headline: `最近一次检查失败（${beijingClock(lastRun.createdAt)}${lastRun.manual ? "，手动" : "，自动"}）${streak}`,
      consecutiveFailures,
    };
  }
  if (counts.failed > 0) {
    return {
      ...base,
      state: "warn",
      headline: `最近一次检查成功（${beijingClock(lastRun.createdAt)}），但今天有 ${counts.failed} 个时间点失败了`,
      consecutiveFailures,
    };
  }
  if (counts.missing > 0) {
    return {
      ...base,
      state: "warn",
      headline: `最近一次检查成功（${beijingClock(lastRun.createdAt)}），但今天少跑了 ${counts.missing} 次`,
      consecutiveFailures,
    };
  }
  return {
    ...base,
    state: "ok",
    headline: `最近一次检查成功（${beijingClock(lastRun.createdAt)}${lastRun.manual ? "，手动" : "，自动"}）`,
    consecutiveFailures,
  };
}

function summarizeManuscripts(data) {
  const records = Object.entries(data || {}).map(([key, record]) => ({
    key,
    id: record?.id || "",
    title: record?.title || "",
    status: record?.status || "",
    lastSeenStatus: record?.last_seen_status || "",
    source: record?.source || "",
    url: record?.url || "",
    firstSeen: shownTime(record?.first_seen),
    lastChecked: shownTime(record?.last_checked),
    archived: Boolean(record?.archived),
    archivedAt: shownTime(record?.archived_at),
    suppressed: Boolean(record?.archive_suppressed),
    stale: Boolean(record?.stale),
  }));
  const active = records.filter((record) => !record.archived);
  const archived = records.filter((record) => record.archived);
  return {
    active: active.sort((left, right) => String(right.lastChecked).localeCompare(String(left.lastChecked))),
    archived: archived.sort((left, right) => String(right.archivedAt).localeCompare(String(left.archivedAt))),
    counts: { total: records.length, active: active.length, archived: archived.length },
  };
}

function unarchiveRecord(data, needle, now = new Date()) {
  const text = String(needle ?? "").trim().toLowerCase();
  if (!text) {
    const error = new Error("需要稿件 ID 或完整标题");
    error.status = 400;
    throw error;
  }
  const next = JSON.parse(JSON.stringify(data || {}));
  const archived = Object.entries(next).filter(
    ([, record]) => record && typeof record === "object" && record.archived,
  );

  // Restore exactly one record. A loose substring used to match several papers
  // at once, so clicking one row could un-archive unrelated ones.
  const byId = archived.filter(([, record]) => String(record.id || "").trim().toLowerCase() === text);
  const byTitle = archived.filter(
    ([, record]) => String(record.title || "").trim().toLowerCase() === text,
  );
  let matches = byId.length ? byId : byTitle;
  if (!matches.length) {
    // A unique fragment is still accepted, so a partially copied title works;
    // anything ambiguous is refused rather than guessed.
    const loose = archived.filter(([, record]) =>
      `${record.id || ""} ${record.title || ""}`.toLowerCase().includes(text),
    );
    if (loose.length === 1) {
      matches = loose;
    } else if (loose.length > 1) {
      const error = new Error("匹配到多篇已归档稿件，请用完整稿件号或完整标题。");
      error.status = 409;
      throw error;
    }
  }
  if (!matches.length) {
    const error = new Error("没有匹配到已归档的稿件，请刷新列表后重试。");
    error.status = 404;
    throw error;
  }

  const [key, record] = matches[0];
  delete record.archived;
  delete record.archived_at;
  delete record.archive_reason;
  record.archive_suppressed = true;
  record.suppress_until_status = record.status || "";
  record.unarchived_at = now.toISOString().slice(0, 19).replace("T", " ");
  return { data: next, restored: [record.id || key] };
}

module.exports = {
  beijingClock,
  beijingWeekday,
  dayKey,
  deriveHealth,
  missingToday,
  nextPlannedRun,
  normalizeRun,
  parseHours,
  plannedWindows,
  summarizeManuscripts,
  unarchiveRecord,
};