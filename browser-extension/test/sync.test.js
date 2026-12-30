import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { STAGES } from "../src/model.js";
import { badgeOf, checkSettings, DEFAULTS as EMPTY, disconnect, load, markSeen, saveSettings, sync } from "../src/sync.js";

const KEY = "IEEE:id:26-tie-0001";
const file = (status, extra = {}) => ({ [KEY]: { id: "26-TIE-0001", title: "A study", status, stage: "review" }, ...extra });

function memory(initial = {}) {
  const values = structuredClone(initial);
  return {
    values,
    get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, values[key]]))),
    set: async (patch) => void Object.assign(values, structuredClone(patch)),
  };
}
const DEFAULTS = { ...EMPTY, stateRepo: "someone/state", codeRepo: "someone/monitor" };
const ready = () => memory({ settings: { ...DEFAULTS, token: "t" } });
const serve = (answer, runs = []) => ({
  fetchManuscripts: async (_settings, etag) => {
    if (answer instanceof Error) throw answer;
    return answer === null || etag === answer.etag ? null : answer;
  },
  fetchRuns: async () => runs,
});
const reply = (data, etag = JSON.stringify(data)) => serve({ data, etag });

test("nothing is requested before a token is saved", async () => {
  const api = { fetchManuscripts: () => assert.fail("requested"), fetchRuns: () => assert.fail("requested") };
  assert.deepEqual(await sync(memory(), 1, api), { changes: [], records: [] });
});

test("first read is quiet, a change is unread until seen, and is reported once", async () => {
  const store = ready();
  assert.equal((await sync(store, 1, reply(file("Submitted")))).changes.length, 0);
  assert.equal(badgeOf(await load(store)).text, "");
  assert.equal((await sync(store, 2, reply(file("Under Review")))).changes.length, 1);
  assert.equal(badgeOf(await load(store)).text, "1");
  assert.equal((await sync(store, 3, reply(file("Under Review")))).changes.length, 0);
  assert.equal(badgeOf(await load(store)).text, "1");
  await markSeen(store, { [KEY]: 2 });
  assert.equal(badgeOf(await load(store)).text, "");
});

test("two changes before a look are shown as one, from what was last seen", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted")));
  await sync(store, 2, reply(file("Under Review")));
  await sync(store, 3, reply(file("Major Revision")));
  const item = store.values.state.unseen[KEY];
  assert.deepEqual([item.from, item.to, item.at], ["Submitted", "Major Revision", 3]);
});

test("the badge counts papers, not submissions", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted")));
  const again = (id) => ({ [`IEEE:id:${id}`]: { id, title: "Same study", status: "Reject", archived: true } });
  await sync(store, 2, reply(file("Submitted", { ...again("X-2024-0001"), ...again("X-2024-0002"), ...again("X-2024-0003") })));
  assert.equal(Object.keys(store.values.state.unseen).length, 3);
  assert.equal(badgeOf(await load(store)).text, "1");
});

test("a change that arrives while the popup is open stays unread", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted")));
  await sync(store, 2, reply(file("Under Review")));
  await sync(store, 3, reply(file("Major Revision")));
  await markSeen(store, { [KEY]: 2 });
  assert.equal(badgeOf(await load(store)).text, "1");
});

test("an error keeps the last good list and shows on the badge", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted")));
  await sync(store, 2, serve(new Error("Token 无效")));
  assert.equal(store.values.state.data[KEY].status, "Submitted");
  assert.equal(store.values.state.error, "Token 无效");
  assert.equal(badgeOf(await load(store)).text, "!");
  // A broken file is an error too, not an empty list.
  await sync(store, 3, reply(["broken"]));
  assert.equal(store.values.state.data[KEY].status, "Submitted");
  // Recovering later still notices what happened in between.
  assert.equal((await sync(store, 4, reply(file("Accept")))).changes.length, 1);
  assert.equal(store.values.state.error, "");
});

test("an unchanged file still refreshes the check time and the run list", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted"), "e1"));
  await sync(store, 2, { ...reply(file("Submitted"), "e1"), fetchRuns: async () => [{ at: 2, conclusion: "success", title: "" }] });
  assert.equal(store.values.state.checkedAt, 2);
  assert.equal(store.values.state.runs.length, 1);
});

test("switching the data repository starts over instead of announcing everything", async () => {
  const store = ready();
  await sync(store, 1, reply(file("Submitted")));
  assert.deepEqual(await saveSettings(store, { ...DEFAULTS, token: "", stateRepo: "a/b" }), {});
  assert.equal(store.values.settings.token, "t");
  const other = { "IEEE:id:x": { id: "X", title: "Other", status: "Accept" } };
  assert.equal((await sync(store, 2, reply(other))).changes.length, 0);
});

test("the badge says when the cloud has stopped checking", async () => {
  const HOUR = 3600 * 1000;
  const now = 100 * HOUR;
  const badge = (runs, extra = {}) => badgeOf({ settings: { token: "t" }, state: { data: file("Submitted"), runs, ...extra } }, now).text;
  const run = (hours, conclusion) => ({ at: now - hours * HOUR, conclusion, title: "Journal Status Monitor (normal window=2026-12-29T08)" });
  assert.equal(badge([run(2, "success")]), "");
  assert.equal(badge([run(13, "success")]), "!");
  assert.equal(badge([run(2, "failure"), run(6, "success")]), "!");
  // Not readable, or never set up: nothing has stopped.
  assert.deepEqual([badge(null), badge([])], ["", ""]);
  assert.equal(badge([run(13, "success")], { unseen: { [KEY]: { key: KEY, type: "status", to: "x", at: 1 } } }), "1", "news comes first");
  assert.equal(badgeOf({ settings: { token: "" }, state: { runs: [run(13, "success")] } }, now).text, "");
  assert.equal(badgeOf({ settings: { token: "t" }, state: { runs: [run(13, "success")] }, schedule: { hours: [8] } }, now).text, "", "one check a day");
});

test("notes about one monitor are not shown for another", async () => {
  const notes = () => ({ accounts: { IEEE: { url: "u", email: "me@example.com" } }, mail: { sender: "me@example.com" }, schedule: { hours: [1] } });
  const kept = ({ values }) => Boolean(values.accounts.IEEE && values.mail.sender && values.schedule);
  const change = (store, codeRepo) => saveSettings(store, { ...DEFAULTS, codeRepo });
  const store = memory({ settings: { ...DEFAULTS, token: "t" }, ...notes() });
  await change(store, DEFAULTS.codeRepo);
  assert.ok(kept(store));
  // Leaving and coming back is no change.
  await disconnect(store);
  await saveSettings(store, { ...DEFAULTS, token: "t" });
  assert.ok(kept(store));
  await disconnect(store);
  await saveSettings(store, { ...DEFAULTS, token: "t", codeRepo: "someone/else" });
  assert.deepEqual([store.values.accounts, store.values.mail, store.values.schedule], [{}, {}, null]);
  Object.assign(store.values, notes());
  await change(store, "someone/else");
  assert.ok(kept(store));
  // Without a monitor for a while, they still belong to the last one.
  await change(store, "");
  assert.ok(kept(store));
  await change(store, DEFAULTS.codeRepo);
  assert.deepEqual(store.values.accounts, {});
});

test("settings are checked before they are saved", () => {
  const problem = (patch) => checkSettings({ ...DEFAULTS, token: "t", ...patch }, EMPTY).problem || "";
  assert.equal(problem({}), "");
  assert.match(problem({ token: " " }), /Token/);
  assert.match(problem({ token: "abc 中文" }), /Token/);
  assert.match(problem({ stateRepo: "data_storage" }), /仓库/);
  assert.match(problem({ stateRepo: "a/b/../c" }), /仓库/);
  assert.equal(problem({ codeRepo: "" }), "");
  assert.equal(problem({ token: "", stateRepo: "", codeRepo: "" }), "", "GitHub is optional");
  assert.equal(checkSettings({ ...DEFAULTS, token: "t", minutes: 1 }, DEFAULTS).settings.minutes, 15);
});

test("the stages match the ones the monitor writes", () => {
  const source = readFileSync(new URL("../../stages.py", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("STAGE_LABELS = {"), source.indexOf("}"));
  const labels = Object.fromEntries([...block.matchAll(/"(\w+)": "([^"]+)"/g)].map((match) => [match[1], match[2]]));
  assert.deepEqual(Object.fromEntries(Object.entries(STAGES).map(([id, stage]) => [id, stage.label])), labels);
});
