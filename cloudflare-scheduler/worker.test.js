import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import worker, { resolveWindow, scheduleConfig, scheduleVars } from "./worker.js";

// A Beijing wall-clock time expressed as a UTC instant.
function beijing(year, month, day, hour, minute) {
  return new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0));
}

test("fires on the configured minute inside a normal hour", () => {
  const window = resolveWindow(beijing(2026, 10, 21, 12, 17), {});
  assert.equal(window?.mode, "normal");
  assert.equal(window?.key, "2026-10-21T12");
  assert.equal(window?.label, "2026-10-21 12:17");
  assert.equal(window?.minutesLate, 0);
});

test("a delayed cron still lands in the same window instead of being dropped", () => {
  for (const minute of [18, 21, 26]) {
    const window = resolveWindow(beijing(2026, 10, 21, 16, minute), {});
    assert.equal(window?.mode, "normal", `minute ${minute}`);
    assert.equal(window?.key, "2026-10-21T16", `minute ${minute}`);
  }
});

test("fallback minutes dedupe to the same window key", () => {
  const onTime = resolveWindow(beijing(2026, 10, 21, 20, 17), {});
  const fallback = resolveWindow(beijing(2026, 10, 21, 20, 27), {});
  assert.equal(onTime?.key, fallback?.key);
});

test("every fallback minute in the cron lands in the window", () => {
  // The cron fires at :17, :27 and :37. With a 10 minute tolerance the :37
  // wake-up was outside the window and silently dropped, so the documented
  // third fallback never existed.
  for (const minute of [17, 27, 37]) {
    const window = resolveWindow(beijing(2026, 10, 21, 12, minute), {});
    assert.equal(window?.mode, "normal", `minute ${minute}`);
    assert.equal(window?.key, "2026-10-21T12", `minute ${minute}`);
  }
});

test("ignore minutes outside the tolerance", () => {
  assert.equal(resolveWindow(beijing(2026, 10, 21, 12, 16), {}), null);
  assert.equal(resolveWindow(beijing(2026, 10, 21, 12, 38), {}), null);
  assert.equal(resolveWindow(beijing(2026, 10, 21, 12, 0), {}), null);
});

test("hours outside the configured set are not triggered", () => {
  assert.equal(resolveWindow(beijing(2026, 10, 21, 9, 17), {}), null);
  assert.equal(resolveWindow(beijing(2026, 10, 21, 23, 17), {}), null);
});

test("Monday 08:xx is the weekly report, other days are normal checks", () => {
  // 2026-10-19 is a Monday.
  assert.equal(resolveWindow(beijing(2026, 10, 19, 8, 17), {})?.mode, "daily_report");
  assert.equal(resolveWindow(beijing(2026, 10, 20, 8, 17), {})?.mode, "normal");
});

test("schedule comes from vars, so cron and trigger logic cannot drift", () => {
  const env = {
    DAILY_REPORT_HOUR: "9",
    WEEKLY_REPORT_DAY: "3",
    NORMAL_HOURS: "9,13,21",
    WINDOW_MINUTE: "5",
    WINDOW_TOLERANCE_MINUTES: "4",
  };
  const config = scheduleConfig(env);
  assert.equal(config.reportHour, 9);
  assert.equal(config.reportDay, 3);
  assert.deepEqual(Array.from(config.normalHours).sort((a, b) => a - b), [9, 13, 21]);

  const wednesdayNine = beijing(2026, 10, 21, 9, 5);
  assert.equal(resolveWindow(wednesdayNine, env)?.mode, "daily_report");
  assert.equal(resolveWindow(beijing(2026, 10, 21, 13, 7), env)?.mode, "normal");
  assert.equal(resolveWindow(beijing(2026, 10, 21, 13, 10), env), null);
  assert.equal(resolveWindow(beijing(2026, 10, 21, 11, 17), env), null);
});

test("normal checks and the weekly report each keep their own minute", () => {
  const env = { WINDOW_MINUTE: "40", NORMAL_MINUTE: "5" };
  // Tuesday 08:05 is a normal check; Monday's 08 o'clock belongs to the report.
  assert.equal(resolveWindow(beijing(2026, 10, 20, 8, 5), env)?.label, "2026-10-20 08:05");
  assert.equal(resolveWindow(beijing(2026, 10, 20, 8, 40), env), null);
  assert.equal(resolveWindow(beijing(2026, 10, 19, 8, 5), env), null);
  assert.equal(resolveWindow(beijing(2026, 10, 19, 8, 40), env)?.mode, "daily_report");
  assert.equal(resolveWindow(beijing(2026, 10, 19, 8, 40), env)?.label, "2026-10-19 08:40");
});

test("a deployment from before NORMAL_MINUTE keeps one shared minute", () => {
  assert.equal(scheduleConfig({ WINDOW_MINUTE: "5" }).normalMinute, 5);
  assert.equal(scheduleConfig({}).normalMinute, 17);
  assert.equal(scheduleConfig({ WINDOW_MINUTE: "40", NORMAL_MINUTE: "0" }).normalMinute, 0);
});

test("invalid vars fall back to the documented defaults", () => {
  const config = scheduleConfig({ NORMAL_HOURS: "not,hours", WINDOW_MINUTE: "abc" });
  assert.equal(config.windowMinute, 17);
  assert.deepEqual(Array.from(config.normalHours).sort((a, b) => a - b), [0, 4, 8, 12, 16, 20]);
});

// ---------------------------------------------- the schedule in the repository
const SAVED = '{"hours":[9,21],"reportDay":0,"reportHour":7}';

/** Runs one wake-up against a pretended GitHub; returns what was dispatched. */
async function wake(date, variable, env = {}, runs = []) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (url.includes("/actions/variables/CHECK_SCHEDULE")) return variable();
    if (options.method === "POST") calls.push(JSON.parse(options.body).inputs);
    return Response.json({ workflow_runs: runs });
  };
  let work;
  try {
    await worker.scheduled({ scheduledTime: date.getTime() }, { GITHUB_TOKEN: "t", ...env }, { waitUntil: (promise) => (work = promise) });
    await work;
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}
const found = () => Response.json({ name: "CHECK_SCHEDULE", value: SAVED });

test("a schedule saved in the repository replaces the deployed one", async () => {
  const old = { NORMAL_HOURS: "12", DAILY_REPORT_HOUR: "8", WEEKLY_REPORT_DAY: "1" };
  assert.deepEqual(await wake(beijing(2026, 10, 21, 9, 17), found, old), [{ mode: "normal", window: "2026-10-21T09" }]);
  assert.deepEqual(await wake(beijing(2026, 10, 21, 12, 17), found, old), []);
  // 2026-10-25 is a Sunday; the report has an hour of its own.
  assert.deepEqual(await wake(beijing(2026, 10, 25, 7, 17), found, old), [{ mode: "daily_report", window: "2026-10-25T07" }]);
  assert.deepEqual(await wake(beijing(2026, 10, 26, 7, 17), found, old), []);
});

test("without a readable schedule the deployed one goes on", async () => {
  const down = () => Promise.reject(new Error("offline"));
  const answers = [404, 403, 500].map((status) => () => new Response("", { status }));
  for (const variable of [...answers, down, () => Response.json({ value: "{}" }), () => Response.json({ value: "nonsense" })]) {
    assert.equal((await wake(beijing(2026, 10, 21, 12, 17), variable)).length, 1);
    assert.equal((await wake(beijing(2026, 10, 21, 9, 17), variable)).length, 0);
  }
});

test("only a check that waits, runs or succeeded covers its window", async () => {
  const run = (status, conclusion, window = "2026-10-21T12") => ({
    status, conclusion, created_at: new Date().toISOString(), display_title: `Journal Status Monitor (normal window=${window})`,
  });
  const none = () => new Response("", { status: 404 });
  const again = async (...runs) => (await wake(beijing(2026, 10, 21, 12, 27), none, {}, runs)).length === 1;
  for (const status of ["queued", "in_progress"]) assert.equal(await again(run(status, null)), false, status);
  assert.equal(await again(run("completed", "success")), false);
  for (const end of ["failure", "cancelled", "timed_out", "startup_failure"]) assert.equal(await again(run("completed", end)), true, end);
  assert.equal(await again(run("completed", "failure"), run("completed", "success")), false);
  assert.equal(await again(run("completed", "success", "2026-10-21T08")), true);
});

test("Sunday may be written as 0 or 7", () => {
  for (const day of ["0", "7"]) {
    assert.equal(resolveWindow(beijing(2026, 10, 25, 8, 17), { WEEKLY_REPORT_DAY: day })?.mode, "daily_report");
    assert.equal(resolveWindow(beijing(2026, 10, 26, 8, 17), { WEEKLY_REPORT_DAY: day })?.mode, "normal");
  }
});

test("a schedule is taken whole or not at all", () => {
  assert.deepEqual(scheduleVars(SAVED), { NORMAL_HOURS: "9,21", WEEKLY_REPORT_DAY: "0", DAILY_REPORT_HOUR: "7" });
  for (const text of ["", "null", "[]", '{"hours":[]}', '{"hours":[24],"reportDay":1,"reportHour":8}', '{"hours":[8],"reportDay":7,"reportHour":8}', '{"hours":["8"],"reportDay":1,"reportHour":8}', '{"hours":[8]}']) {
    assert.deepEqual(scheduleVars(text), {}, text);
  }
});

test("the cron wakes the Worker in every hour", () => {
  const toml = readFileSync(new URL("./wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /crons = \[\s*"17,27,37 \* \* \* \*"\s*\]/);
});
