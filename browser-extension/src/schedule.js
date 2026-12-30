// When the cloud monitor checks, and what became of each check.
//
// The schedule is the repository variable CHECK_SCHEDULE. The Cloudflare Worker
// (cloudflare-scheduler/worker.js) reads it at every wake-up, so both must agree
// on its form. All hours are Beijing time, on every computer.

export const SCHEDULE = "CHECK_SCHEDULE";
/** What the Worker does while nothing was ever saved; 0 is Sunday. */
export const STANDARD = { hours: [0, 4, 8, 12, 16, 20], reportDay: 1, reportHour: 8 };
export const DAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** The first wake-up of every window; :27 and :37 are second chances. */
export const MINUTE = 17;
/** How many runs to ask for: a day of hourly checks fits. */
export const RUNS = 30;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BEIJING = 8 * HOUR;
// After the last second chance, plus the time a check takes.
const SETTLED = 50 * 60 * 1000;

/** {schedule}, or {problem} for the user. */
export function checkSchedule({ hours, reportDay, reportHour }) {
  const within = (value, last) => Number.isInteger(value) && value >= 0 && value <= last;
  const chosen = [...new Set((Array.isArray(hours) ? hours : []).map(Number))].sort((a, b) => a - b);
  if (!chosen.length) return { problem: "每天至少选一个检查时间" };
  const [day, hour] = [Number(reportDay), Number(reportHour)];
  if (!chosen.every((one) => within(one, 23)) || !within(day, 6) || !within(hour, 23)) return { problem: "检查时间不对，请重新选择" };
  return { schedule: { hours: chosen, reportDay: day, reportHour: hour } };
}

/** The variable's text as a schedule, or null. */
export function parseSchedule(text) {
  try {
    return checkSchedule(JSON.parse(text)).schedule || null;
  } catch {
    return null;
  }
}

/** The checks planned for the Beijing day of `time`: [{key: "2026-12-29T08", at, report}]. */
export function windowsOf({ hours, reportDay, reportHour }, time) {
  const day = Math.floor((time + BEIJING) / DAY) * DAY;
  const reports = new Date(day).getUTCDay() === reportDay;
  const all = [...new Set([...hours, ...(reports ? [reportHour] : [])])].sort((a, b) => a - b);
  return all.map((hour) => ({
    key: new Date(day + hour * HOUR).toISOString().slice(0, 13),
    at: day + hour * HOUR + MINUTE * 60 * 1000 - BEIJING,
    report: reports && hour === reportHour,
  }));
}

export function nextWindow(schedule, now) {
  return [now, now + DAY].flatMap((time) => windowsOf(schedule, time)).find((window) => window.at > now);
}

const KINDS = { normal: "检查", daily_report: "周报", test: "测试邮件" };

/** One run in words: {at, url, kind, manual, state, result}. `window` is what it was started for. */
export function readRun({ at, url, title, conclusion }) {
  const mode = /\((\w+) window=/.exec(title)?.[1];
  const window = /window=(\d{4}-\d{2}-\d{2}T\d{2})\b/.exec(title)?.[1] || "";
  const [state, result] =
    { null: ["busy", "进行中"], success: ["good", "成功"], cancelled: ["quiet", "已取消"], skipped: ["quiet", "已跳过"] }[conclusion ?? null] || ["bad", "失败"];
  return { at, url, window, manual: !window, kind: KINDS[mode] || "检查", test: mode === "test", state, result };
}

/**
 * All runs in words, newest first as GitHub lists them. A window is only started
 * again when the run before it failed; that one ends green all the same, so that
 * GitHub sends no mail about it (retry_window.py), but it was no success.
 */
export function readRuns(runs) {
  const later = new Set();
  return (runs || []).map(readRun).map((run) => {
    const held = later.has(run.window) && run.state === "good";
    if (run.window) later.add(run.window);
    return held ? { ...run, state: "quiet", result: "没查成，已重试" } : run;
  });
}

/** Today's checks: how many are planned, done, and overdue without a success. */
export function today(schedule, runs, now) {
  const planned = windowsOf(schedule, now);
  const read = readRuns(runs);
  // GitHub only listed the latest runs: nothing can be said about earlier ones.
  const from = read.length >= RUNS ? read.at(-1).at : 0;
  const has = (key, states) => read.some((run) => run.window === key && states.includes(run.state));
  return {
    planned: planned.length,
    done: planned.filter(({ key }) => has(key, ["good"])).length,
    missed: runs ? planned.filter(({ key, at }) => at >= from && at + SETTLED < now && !has(key, ["good", "busy"])).length : 0,
  };
}

/** How long the monitor may be silent: three rounds of the standard schedule, two of a rarer one. */
export function patience({ hours }) {
  const gaps = hours.map((hour, index) => (hours[index + 1] ?? hours[0] + 24) - hour);
  return Math.max(12, 2 * Math.max(...gaps) + 1) * HOUR;
}
