import assert from "node:assert/strict";
import test from "node:test";

import worker, { resolveWindow, scheduleVars } from "../../cloudflare-scheduler/worker.js";
import { checkSchedule, nextWindow, parseSchedule, patience, readRun, readRuns, RUNS, STANDARD, today, windowsOf } from "../src/schedule.js";

const HOUR = 60 * 60 * 1000;
// Tuesday 29 December 2026, 20:30 in Beijing.
const NOW = Date.parse("2026-12-29T12:30:00Z");
const run = (window, conclusion = "success", mode = "normal") => ({
  at: Date.parse(`${window}:17:00+08:00`), url: "u", title: `Journal Status Monitor (${mode} window=${window})`, conclusion,
});

test("a schedule is checked before it is saved and when it is read", () => {
  assert.deepEqual(checkSchedule({ hours: [20, 8, 8], reportDay: 0, reportHour: 9 }).schedule, { hours: [8, 20], reportDay: 0, reportHour: 9 });
  assert.match(checkSchedule({ ...STANDARD, hours: [] }).problem, /至少选一个/);
  for (const wrong of [{ hours: [24] }, { hours: [1.5] }, { reportDay: 7 }, { reportHour: -1 }, { reportDay: undefined }]) assert.ok(checkSchedule({ ...STANDARD, ...wrong }).problem);
  assert.deepEqual(parseSchedule(JSON.stringify(STANDARD)), STANDARD);
  for (const text of [undefined, "", "null", "[]", "{}", '{"hours":"8"}']) assert.equal(parseSchedule(text), null);
});

test("the Cloudflare Worker starts exactly the checks that are announced here", () => {
  const schedules = [STANDARD, { hours: [3], reportDay: 0, reportHour: 23 }, { hours: [0, 9, 23], reportDay: 3, reportHour: 9 }];
  for (const schedule of schedules) {
    const env = scheduleVars(JSON.stringify(schedule));
    assert.ok(env.NORMAL_HOURS, "the Worker understands the variable");
    const started = [];
    const from = Date.parse("2026-12-27T16:00:00Z");
    for (let minute = 17; minute < 8 * 24 * 60; minute += 60) {
      const window = resolveWindow(new Date(from + minute * 60000), env);
      if (window) started.push({ key: window.key, at: from + minute * 60000, report: window.mode === "daily_report" });
    }
    const announced = Array.from({ length: 8 }, (_, day) => windowsOf(schedule, from + day * 24 * HOUR)).flat();
    assert.deepEqual(announced, started);
  }
  assert.ok(worker.scheduled);
});

test("the next check may be tomorrow's first", () => {
  assert.equal(nextWindow(STANDARD, NOW).key, "2026-12-30T00");
  assert.equal(nextWindow(STANDARD, NOW - HOUR).key, "2026-12-29T20");
  // The weekly report is a check of its own when no other falls on its hour.
  assert.deepEqual(nextWindow({ hours: [23], reportDay: 3, reportHour: 9 }, NOW + 3 * HOUR), { key: "2026-12-30T09", at: Date.parse("2026-12-30T01:17:00Z"), report: true });
});

test("today counts what was planned, done and overdue", () => {
  const all = ["2026-12-29T16", "2026-12-29T12", "2026-12-29T08", "2026-12-29T04", "2026-12-29T00"];
  assert.deepEqual(today(STANDARD, all.map((key) => run(key)), NOW), { planned: 6, done: 5, missed: 0 }, "20:17 may still be on its way");
  assert.deepEqual(today(STANDARD, all.map((key) => run(key)), NOW + HOUR), { planned: 6, done: 5, missed: 1 });
  // A second chance makes good for a failure; a check that is running is not overdue.
  const mixed = [run("2026-12-29T16", null), run("2026-12-29T12"), run("2026-12-29T12", "failure"), run("2026-12-29T08", "failure"), run("2026-12-29T04", "cancelled"), run("2026-12-29T00")];
  assert.deepEqual(today(STANDARD, mixed, NOW), { planned: 6, done: 2, missed: 2 });
  assert.deepEqual(today(STANDARD, null, NOW), { planned: 6, done: 0, missed: 0 }, "no list, no accusation");
  const full = Array.from({ length: RUNS }, () => run("2026-12-29T16"));
  assert.equal(today(STANDARD, full, NOW).missed, 0, "earlier runs are off the list");
});

test("a run that only started the next try was no success", () => {
  const runs = [run("2026-12-29T16", null), run("2026-12-29T16"), run("2026-12-29T12"), run("2026-12-29T12"), run("2026-12-29T08"), run("manual"), run("manual")];
  assert.deepEqual(readRuns(runs).map((one) => one.result), ["进行中", "没查成，已重试", "成功", "没查成，已重试", "成功", "成功", "成功"]);
  assert.equal(today(STANDARD, runs, NOW).done, 2);
  // The last try failed too.
  assert.deepEqual(today(STANDARD, [run("2026-12-29T16", "failure"), run("2026-12-29T16")], NOW).done, 0);
  assert.deepEqual(readRuns(null), []);
});

test("a run is described in words", () => {
  assert.deepEqual(readRun(run("2026-12-28T08", "success", "daily_report")), { at: Date.parse("2026-12-28T00:17:00Z"), url: "u", window: "2026-12-28T08", manual: false, kind: "周报", test: false, state: "good", result: "成功" });
  const byHand = (mode, conclusion) => readRun({ at: 1, url: "", title: `Journal Status Monitor (${mode} window=manual)`, conclusion });
  assert.deepEqual([byHand("test", null).kind, byHand("test", null).state, byHand("test", null).test, byHand("normal", "timed_out").result, byHand("normal", "cancelled").state], ["测试邮件", "busy", true, "失败", "quiet"]);
});

test("a rare schedule may be silent for longer", () => {
  assert.equal(patience(STANDARD), 12 * HOUR);
  assert.equal(patience({ hours: [8, 20] }), 25 * HOUR);
  assert.equal(patience({ hours: [8] }), 49 * HOUR);
  assert.equal(patience({ hours: [9, 10, 11] }), 45 * HOUR);
});
