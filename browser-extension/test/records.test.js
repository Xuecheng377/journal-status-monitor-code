import assert from "node:assert/strict";
import test from "node:test";

import { lastChange, readRecords } from "../src/model.js";
import { absorb, combine } from "../src/records.js";

const T = Date.parse("2026-12-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const URL = "https://mc.manuscriptcentral.com/tie-ieee";
const KEY = "IEEE:id:26-tie-0001";
const row = (status, extra = {}) => ({ id: "26-TIE-0001", title: "A study", status, url: URL, revision: 0, submittedAt: "", ...extra });
const steps = (record) => record.history.map((item) => `${item.status}@${item.at.slice(0, 10)}${item.start ? "*" : ""}`);

test("a record starts with the first look and keeps a timeline", () => {
  let own = absorb({}, [row("Submitted", { submittedAt: "2026-11-30" })], T);
  own = absorb(own, [row("Submitted")], T + DAY);
  own = absorb(own, [row("Under Review")], T + 2 * DAY);
  const record = own[KEY];
  assert.deepEqual(steps(record), ["Submitted@2026-12-01*", "Under Review@2026-12-03"]);
  assert.deepEqual([record.stage, record.archived, record.submitted_at, record.first_seen.slice(0, 10)], ["review", false, "2026-11-30", "2026-12-01"]);
  const [shown] = readRecords(own);
  assert.deepEqual([shown.journal.short, lastChange(shown)], ["TIE", T + 2 * DAY]);
});

test("an unreadable status changes nothing, and an ended paper stays ended", () => {
  let own = absorb({}, [row("Under Review")], T);
  own = absorb(own, [row("Unknown")], T + DAY);
  assert.deepEqual([own[KEY].status, own[KEY].stale, own[KEY].history.length], ["Under Review", true, 1]);
  own = absorb(own, [row("Accept (02-Dec-2026)")], T + 2 * DAY);
  assert.deepEqual([own[KEY].stale, own[KEY].archived], [undefined, true]);
  own = absorb(own, [row("In Production")], T + 3 * DAY);
  assert.equal(own[KEY].status, "Accept (02-Dec-2026)");
  assert.equal(Object.keys(absorb(own, [], T + 4 * DAY)).length, 1, "a paper that is no longer listed stays");
});

test("a row without a number is kept under its title", () => {
  const own = absorb({}, [row("Draft", { id: "A study without number", title: "A Study: without Number" })], T);
  assert.deepEqual(Object.keys(own), ["IEEE:title:a study: without number"]);
});

const cloud = (status, checked, history, extra = {}) => ({
  [KEY]: { id: "26-TIE-0001", title: "A study", status, stage: "review", source: "IEEE", url: `${URL}?PARAMS=x`, first_seen: "2026-10-01 00:00:00", last_checked: checked, archived: false, history, ...extra },
});
const at = (day, status, start) => ({ at: `2026-${day}T00:00:00+00:00`, status, stage: "review", ...(start && { start }) });

test("whoever looked last knows the status, and both timelines become one", () => {
  const own = absorb(absorb({}, [row("Submitted")], T), [row("Under Review")], T + DAY);
  const before = cloud("Submitted", "2026-11-20 08:00:00", [at("10-01", "Submitted", true)], { submitted_at: "2026-09-30" });
  let [record] = Object.values(combine(before, own));
  assert.deepEqual([record.status, record.submitted_at, record.first_seen], ["Under Review", "2026-09-30", "2026-10-01 00:00:00"]);
  assert.deepEqual(steps(record), ["Submitted@2026-10-01*", "Under Review@2026-12-02"]);
  // The cloud notices the same change later: still one change.
  const same = cloud("Under Review", "2026-12-03 08:00:00", [at("10-01", "Submitted", true), at("12-03", "Under Review")]);
  assert.deepEqual(steps(combine(same, own)[KEY]), ["Submitted@2026-10-01*", "Under Review@2026-12-02"]);
  // The browser was closed and the cloud saw the next step.
  const later = cloud("Accept", "2026-12-20 08:00:00", [at("10-01", "Submitted", true), at("12-03", "Under Review"), at("12-20", "Accept")], { archived: true });
  record = combine(later, own)[KEY];
  assert.deepEqual([record.status, record.archived, record.history.length], ["Accept", true, 3]);
});

test("one side alone is taken as it is", () => {
  const own = absorb({}, [row("Submitted")], T);
  assert.deepEqual(combine(undefined, own), own);
  const file = cloud("Submitted", "2026-11-20 08:00:00", []);
  assert.deepEqual(combine(file, undefined), file);
});
