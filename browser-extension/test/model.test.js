import assert from "node:assert/strict";
import test from "node:test";

import {
  STAGES, ageText, countByFilter, diffRecords, filterRecords, groupByJournal, healthOf, journalOf,
  lastChange, newsOf, noticeOf, papersOf, parseTime, readRecords, safeUrl, snapshotOf, toMarkdown,
} from "../src/model.js";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const HOUR = 3600 * 1000;

export const FILE = {
  "IEEE:id:26-tie-0001": {
    id: "26-TIE-0001", title: "A study of testable things", status: "Major Revision (18-Nov-2026)", stage: "revision",
    source: "IEEE", url: "https://mc.manuscriptcentral.com/tie-ieee", first_seen: "2026-10-21 17:02:48",
    submitted_at: "2026-10-02", archived: false,
    history: [
      { at: "2026-10-21T17:02:48+00:00", status: "Under Review", stage: "review", start: true },
      { at: "2026-11-18T04:20:00+00:00", status: "Major Revision (18-Nov-2026)", stage: "revision" },
    ],
  },
  "IEEE:id:ase-2025-0001": {
    id: "ASE-2025-0001", title: "Another study", status: "Accept (07-Oct-2025)", stage: "accepted",
    source: "IEEE", url: "https://mc.manuscriptcentral.com/t-ase", first_seen: "2026-07-03 14:19:35", archived: true,
  },
};

test("times without an offset are UTC, because the runner writes them", () => {
  assert.equal(parseTime("2026-10-21 17:02:48"), Date.UTC(2026, 9, 21, 17, 2, 48));
  assert.equal(parseTime("2026-10-21T17:02:48+08:00"), Date.UTC(2026, 9, 21, 9, 2, 48));
  assert.equal(parseTime("2026-10-02"), Date.UTC(2026, 9, 2));
  for (const bad of ["", null, undefined, "yesterday", "2026-99-99"]) assert.equal(parseTime(bad), null);
});

test("records from before stages and timelines still load", () => {
  const [record] = readRecords({ "IEEE:id:x": { id: "X-1", status: "Under Review" } });
  assert.equal(record.stage, "other");
  assert.deepEqual(record.history, []);
  assert.equal(lastChange(record), null);
  assert.equal(record.title, "未命名稿件");
});

test("a file that is not a manuscript list is refused", () => {
  for (const bad of [null, [], "text", 3]) assert.throws(() => readRecords(bad), /格式/);
  assert.deepEqual(readRecords({}), []);
});

test("only https links are offered", () => {
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(safeUrl("http://mc.manuscriptcentral.com/tie-ieee"), "");
  assert.equal(safeUrl("not a url"), "");
  assert.equal(safeUrl("https://mc.manuscriptcentral.com/t-ase"), "https://mc.manuscriptcentral.com/t-ase");
});

test("the journal comes from the portal address", () => {
  assert.equal(journalOf("https://mc.manuscriptcentral.com/tie-ieee?x=1", "IEEE").short, "TIE");
  assert.equal(journalOf("https://mc.manuscriptcentral.com/tii", "IEEE").short, "TII");
  assert.equal(journalOf("https://mc.manuscriptcentral.com/some-journal", "IEEE").name, "SOME-JOURNAL");
  assert.equal(journalOf("https://www.editorialmanager.com/apen/default.aspx", "Elsevier").name, "APEN");
  assert.equal(journalOf("https://example.org/login", "IEEE").name, "IEEE");
  assert.equal(journalOf("", "").name, "未知来源");
});

test("the first read is a baseline, later reads report each change once", () => {
  const records = readRecords(FILE);
  assert.deepEqual(diffRecords(undefined, records), []);
  assert.deepEqual(diffRecords(snapshotOf(records), records), []);
  // A paper gets its number: another key, but no new paper.
  const [named] = records;
  const waiting = { ...named, key: "IEEE:title:x", status: "Submitted" };
  assert.deepEqual(diffRecords({ [waiting.key]: "Submitted" }, [named], [waiting]), [{ key: named.key, type: "status", from: "Submitted", to: named.status }]);
  assert.deepEqual(diffRecords({ [waiting.key]: "Submitted" }, [named, waiting], [waiting]), [{ key: named.key, type: "new", to: named.status }]);
  assert.deepEqual(diffRecords({ "IEEE:id:26-tie-0001": "Under Review" }, records), [
    { key: "IEEE:id:26-tie-0001", type: "status", from: "Under Review", to: "Major Revision (18-Nov-2026)" },
    { key: "IEEE:id:ase-2025-0001", type: "new", to: "Accept (07-Oct-2025)" },
  ]);
});

test("filters, counts and search agree", () => {
  const records = readRecords(FILE);
  assert.deepEqual(countByFilter(records), { active: 1, revision: 1, ended: 1, all: 2 });
  assert.equal(filterRecords(records, "all", "需修改").length, 1);
  assert.equal(filterRecords(records, "all", "automation another").length, 1);
  assert.equal(filterRecords(records, "active", "another").length, 0);
});

const round = (id, status, extra = {}) => ({
  [`IEEE:id:${id.toLowerCase()}`]: {
    id, title: "A Sample Study: Semi-automatic Methods", status, stage: "rejected", archived: true,
    url: "https://mc.manuscriptcentral.com/tfs-ieee", ...extra,
  },
});
const ROUNDS = {
  ...round("TFS-2020-0001", "Reject and Resubmit (02-Jan-2020)"),
  ...round("TFS-2020-0003", "Accept (02-Nov-2020)", { stage: "accepted", title: "A sample study - Semiautomatic methods." }),
  ...round("TFS-2020-0002", "Reject and Resubmit (02-Jun-2020)"),
};

test("submissions with one title in one journal are one paper, the latest first", () => {
  const papers = papersOf(readRecords({ ...ROUNDS, ...FILE }));
  assert.equal(papers.length, 3);
  assert.equal(papers[0].id, "TFS-2020-0003");
  assert.deepEqual(papers[0].earlier.map((one) => one.id), ["TFS-2020-0002", "TFS-2020-0001"]);
  assert.deepEqual(papers[1].earlier, []);
  assert.equal(papers[0].journal.short, "TFS");
  assert.deepEqual(countByFilter(papers), { active: 1, revision: 1, ended: 2, all: 3 });
  assert.equal(filterRecords(papers, "all", "2020-0001").length, 1, "an earlier number still finds the paper");
  assert.match(toMarkdown(papers, NOW), /以前的投稿：\n  - TFS-2020-0002：已拒稿/);
});

test("the current submission is the ongoing one, then the latest", () => {
  const first = (data) => papersOf(readRecords(data))[0].id;
  assert.equal(first({ ...round("TFS-2021-0001", "Withdrawn"), ...round("TFS-2020-0003", "Under Review", { archived: false }) }), "TFS-2020-0003");
  assert.equal(first({ ...round("25-TFS-0900", "Reject"), ...round("26-TFS-0002", "Reject") }), "26-TFS-0002");
  assert.equal(first({ ...round("A-1", "Reject", { submitted_at: "2026-05-01" }), ...round("A-2", "Reject", { submitted_at: "2026-01-01" }) }), "A-1");
});

test("different papers are never put together", () => {
  const count = (data) => papersOf(readRecords(data)).length;
  assert.equal(count({ ...round("T-1", "Reject", { title: "Sample Study Part I" }), ...round("T-2", "Reject", { title: "Sample Study Part II" }) }), 2);
  assert.equal(count({ ...round("T-1", "Reject"), ...round("T-2", "Reject", { url: "https://mc.manuscriptcentral.com/tie-ieee" }) }), 2);
  assert.equal(count({ ...round("T-1", "Reject", { title: "" }), ...round("T-2", "Reject", { title: "" }) }), 2);
  assert.equal(count({ ...round("T-1", "Reject", { title: "Untitled" }), ...round("T-2", "Reject", { title: "Untitled" }) }), 2);
});

test("a paper submitted again is news of a known paper, not a new one", () => {
  const [paper] = papersOf(readRecords(ROUNDS));
  const [last, middle, old] = [paper, ...paper.earlier].map((one) => one.key);
  const isNew = { type: "new", to: "x" };
  assert.equal(newsOf(paper, {}), null);
  assert.equal(newsOf(paper, { [last]: isNew, [middle]: isNew, [old]: isNew }).type, "new");
  assert.equal(newsOf(paper, { [last]: isNew }).type, "again");
  assert.match(noticeOf(newsOf(paper, { [last]: isNew })).title, /^再次投稿：TFS-2020-0003$/);
  const earlier = newsOf(paper, { [middle]: { type: "status", from: "Under Review", to: "Reject and Resubmit" } });
  assert.deepEqual([earlier.type, earlier.from, earlier.record.id], ["earlier", undefined, "TFS-2020-0002"]);
  assert.match(noticeOf(earlier).title, /^已拒稿：TFS-2020-0002$/);
});

test("groups put ongoing papers first", () => {
  assert.deepEqual(groupByJournal(readRecords(FILE)).map((group) => group.journal.short), ["TIE", "T-ASE"]);
});

test("age says what it is counted from", () => {
  const [record, ended] = readRecords(FILE);
  assert.equal(ageText(record, NOW), "已投 87 天");
  assert.equal(ageText({ ...record, submittedAt: null }, NOW), "已跟踪 67 天");
  assert.equal(ageText(ended, NOW), "");
});

test("health tells a dead monitor from a quiet one", () => {
  const run = (hours, conclusion, title = "Journal Status Monitor (normal window=x)") => ({ at: NOW - hours * HOUR, conclusion, title });
  assert.equal(healthOf(null, NOW).state, "unknown");
  assert.equal(healthOf([], NOW).state, "bad");
  assert.deepEqual(healthOf([run(2, "success")], NOW), { state: "good", text: "云端 2 小时前检查过" });
  assert.equal(healthOf([run(1, "failure"), run(5, "success")], NOW).state, "bad");
  assert.equal(healthOf([run(30, "success")], NOW).text, "云端已经 1 天没有成功检查");
  assert.equal(healthOf([run(0, null), run(4, "success")], NOW).state, "busy");
  // A successful test mail must not hide that the checks stopped.
  assert.equal(healthOf([run(1, "success", "Journal Status Monitor (test window=manual)"), run(30, "success")], NOW).state, "bad");
  // Replaced in the queue: says nothing about the monitor either way.
  assert.equal(healthOf([run(0, null), run(0.1, "cancelled"), run(4, "success")], NOW).state, "busy");
  assert.equal(healthOf([run(1, "cancelled"), run(4, "success")], NOW).text, "云端 4 小时前检查过");
  assert.deepEqual(healthOf([run(1, "cancelled")], NOW), { state: "bad", text: "云端还没有成功检查过" });
});

test("a notice names the paper, the stage and both statuses", () => {
  const [record] = readRecords(FILE);
  const notice = noticeOf({ type: "status", from: "Under Review", to: record.status, record });
  assert.equal(notice.title, "需修改：26-TIE-0001");
  assert.match(notice.message, /Under Review → Major Revision/);
});

test("the export contains the timeline and cannot be broken by a title", () => {
  const records = readRecords({ a: { ...FILE["IEEE:id:26-tie-0001"], title: "# A *starred*\n<b>title</b>" } });
  const text = toMarkdown(records, NOW);
  assert.match(text, /### \\# A \\\*starred\\\* \\<b\\>title/);
  assert.match(text, /Under Review（开始记录）/);
  assert.match(text, /- 当前状态：需修改/);
});

test("every stage has a label, a tone and a step", () => {
  for (const stage of Object.values(STAGES)) {
    assert.ok(stage.label && stage.tone);
    assert.ok(stage.step >= 0 && stage.step <= 5);
  }
  // A full bar reads as "finished", so a paper waiting for its revision has none.
  assert.ok(STAGES.revision.step < 5);
});
