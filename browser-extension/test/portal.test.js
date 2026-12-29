import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { addressOf, JOURNALS, journalByCode, siteOf } from "../src/journals.js";
import { readRows } from "../src/portal.js";
import { isEnded, stageOf } from "../src/status.js";

const cases = JSON.parse(readFileSync(new URL("../../tests/portal_cases.json", import.meta.url), "utf8"));
const TIE = addressOf("tie-ieee");

test("rows are read exactly as the monitor reads them", () => {
  assert.ok(cases.rows.length > 50);
  for (const { rows, found } of cases.rows) {
    const got = readRows(rows, TIE).map((item) => [item.id, item.title, item.status, item.revision, item.submittedAt]);
    assert.deepEqual(got, found, JSON.stringify(rows));
  }
});

test("statuses mean the same as for the monitor", () => {
  for (const [status, stage, ended] of cases.statuses) assert.deepEqual([stageOf(status), isEnded(status)], [stage, ended], status);
});

test("column names may come from the header row of the table", () => {
  const cells = ["Zebra Stage\nContact Journal", "26-TIE-0001", "A Study of Testable Things", "01-Oct-2026", "02-Oct-2026"];
  const headers = [["Author Dashboard"], ["STATUS", "ID", "TITLE", "CREATED", "SUBMITTED"]];
  const [record] = readRows([{ cells, labels: ["", "", "", "", ""], headers }], TIE);
  assert.deepEqual([record.status, record.id, record.submittedAt, record.url], ["Zebra Stage", "26-TIE-0001", "2026-10-02", TIE]);
});

test("the journal list has no double or malformed entries", () => {
  assert.ok(JOURNALS.length > 70);
  for (const place of [0, 1, 2]) {
    const values = JOURNALS.map((journal) => journal[place]);
    assert.equal(new Set(values).size, values.length, values.filter((value, index) => values.indexOf(value) !== index).join());
  }
  for (const [code, name, short] of JOURNALS) assert.ok(/^[a-z0-9-]+$/.test(code) && /^IEEE/.test(name) && short, code);
  assert.equal(journalByCode("TIE-IEEE").short, "TIE");
  assert.equal(journalByCode("constructor"), undefined);
  assert.equal(siteOf("https://MC.manuscriptcentral.com/TIE-IEEE/login?x=1"), "mc.manuscriptcentral.com/tie-ieee");
});
