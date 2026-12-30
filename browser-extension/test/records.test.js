import assert from "node:assert/strict";
import test from "node:test";

import { isGone, lastChange, readRecords } from "../src/model.js";
import { absorb as absorbAt, combine, hasNumber } from "../src/records.js";

const T = Date.parse("2026-12-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const URL = "https://mc.manuscriptcentral.com/tie-ieee";
const SITE = "mc.manuscriptcentral.com/tie-ieee";
const KEY = "IEEE:id:26-tie-0001";
const absorb = (own, rows, now) => absorbAt(own, rows, now, SITE);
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
  assert.deepEqual(absorb(own, [], T + 90 * DAY), own, "nothing is said about an ended paper that is no longer listed");
});

test("a row without a number is kept under its title", () => {
  const own = absorb({}, [row("Draft", { id: "A study without number", title: "A Study: without Number" })], T);
  assert.deepEqual(Object.keys(own), ["IEEE:title:a study: without number"]);
});

test("a paper that is gone from the list is marked, and dropped after a month", () => {
  const other = { ...row("Under Review", { id: "TASE-2026-0007", title: "Another" }), url: "https://mc.manuscriptcentral.com/t-ase" };
  const start = absorb({ other: { ...other, source: "IEEE" } }, [row("Under Review")], T);
  let own = absorb(start, [], T + DAY);
  own = absorb(own, [], T + 3 * DAY);
  assert.equal(own[KEY].missing_since, new Date(T + DAY).toISOString(), "counted from the first look without it");
  assert.equal(own.other.missing_since, undefined, "another journal's list says nothing about it");
  const [, shown] = readRecords(own);
  assert.deepEqual([isGone(shown, T + DAY + 1000), isGone(shown, T + 2 * DAY)], [false, true], "one look may have been a hiccup");
  for (const status of ["Under Review", "Unknown"]) assert.equal(absorb(own, [row(status)], T + 4 * DAY)[KEY].missing_since, undefined, "back again");
  assert.deepEqual(Object.keys(absorb(own, [], T + 31 * DAY)), ["other"]);
});

test("a title is no number, whatever it contains", () => {
  for (const [id, title, expected] of [
    ["26-TIE-0001", "A study", true], ["12345", "A study", true], ["5G Networks in 2026", "5G Networks in 2026", false],
    ["A 6-DOF stage with a very long name", "A 6-DOF stage with a very long name that goes on", false], ["", "A study", false],
  ]) assert.equal(hasNumber({ id, title }), expected, id);
  const own = absorb({}, [row("Submitted", { id: "5G Networks", title: "5G Networks" })], T);
  assert.deepEqual(Object.keys(own), ["IEEE:title:5g networks"]);
});

test("a row without a number finds the record it belongs to", () => {
  const nameless = (status, title = "A study") => row(status, { id: title, title });
  // The number arrives later: the same paper goes on under its number.
  let own = absorb({}, [nameless("Submitted")], T);
  own = absorb(own, [row("Under Review")], T + DAY);
  assert.deepEqual([Object.keys(own), steps(own[KEY])], [[KEY], ["Submitted@2026-12-01*", "Under Review@2026-12-02"]]);
  // It is missing once: still that paper, and the number stays.
  own = absorb(own, [nameless("Minor Revision")], T + 2 * DAY);
  assert.deepEqual([Object.keys(own), own[KEY].id, own[KEY].status], [[KEY], "26-TIE-0001", "Minor Revision"]);
  // On the page twice, the row with the number counts, in any order.
  for (const rows of [[nameless("Draft"), row("Minor Revision")], [row("Minor Revision"), nameless("Draft")]]) {
    assert.deepEqual(absorb(own, rows, T + 3 * DAY)[KEY].history, own[KEY].history);
  }
  // After the end it is the next submission, unless it says the same, or nothing yet.
  const ended = absorb(own, [row("Reject")], T + 4 * DAY);
  assert.equal(Object.keys(absorb(ended, [nameless("Submitted")], T + 5 * DAY)).length, 2);
  assert.equal(Object.keys(absorb(ended, [nameless("Reject")], T + 5 * DAY)).length, 1);
  assert.equal(Object.keys(absorb(ended, [nameless("Draft")], T + 5 * DAY)).length, 1);
  // Another number is another submission.
  assert.equal(Object.keys(absorb(own, [row("Submitted", { id: "26-TIE-0002" })], T + 5 * DAY)).length, 2);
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

test("the two sides agree on one record while only one of them has the number", () => {
  const nameless = { "IEEE:title:a study": { ...cloud("Submitted", "2026-11-20 08:00:00", [at("10-01", "Submitted", true)])[KEY], id: "A study" } };
  const own = absorb({}, [row("Under Review")], T);
  let merged = combine(nameless, own);
  assert.deepEqual([Object.keys(merged), merged[KEY].id, merged[KEY].status], [[KEY], "26-TIE-0001", "Under Review"]);
  const mine = absorb({}, [row("Submitted", { id: "A study" })], T);
  merged = combine(cloud("Under Review", "2026-12-20 08:00:00", [at("10-01", "Submitted", true), at("12-20", "Under Review")]), mine);
  assert.deepEqual([Object.keys(merged), merged[KEY].id, merged[KEY].status], [[KEY], "26-TIE-0001", "Under Review"]);
  // An ended submission and the next one, still without a number, are two.
  assert.equal(Object.keys(combine(cloud("Reject", "2026-11-20 08:00:00", [], { archived: true }), mine)).length, 2);
});

test("a paper is only gone when the one that looked last says so", () => {
  const own = absorb({}, [row("Under Review")], T);
  const gone = { missing_since: "2026-11-20 08:00:00" };
  assert.equal(combine(cloud("Under Review", "2026-11-21 08:00:00", [], gone), own)[KEY].missing_since, undefined);
  assert.equal(combine(cloud("Under Review", "2026-12-21 08:00:00", [], gone), own)[KEY].missing_since, gone.missing_since);
});

test("a stored record without an address breaks nothing", () => {
  const odd = { x: { id: "X-2026-0001", title: "A study", status: "Submitted" }, y: { status: "Submitted" } };
  assert.equal(Object.keys(combine(odd, absorb(odd, [row("Submitted")], T))).length, 3);
});

test("one side alone is taken as it is", () => {
  const own = absorb({}, [row("Submitted")], T);
  assert.deepEqual(combine(undefined, own), own);
  const file = cloud("Submitted", "2026-11-20 08:00:00", []);
  assert.deepEqual(combine(file, undefined), file);
});
