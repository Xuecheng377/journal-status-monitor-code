import assert from "node:assert/strict";
import test from "node:test";

import { digest, handOver, papersText } from "../src/handover.js";
import { dueSites, readAll, record, removeAll, saveAll } from "../src/logins.js";
import { badgeOf, DEFAULTS, disconnect, load, saveSettings, showDemo, sync } from "../src/sync.js";

const TIE = "https://mc.manuscriptcentral.com/tie-ieee";
const SITE = "mc.manuscriptcentral.com/tie-ieee";
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-29T08:00:00Z");
const ADD = { urls: [TIE], email: "me@example.com", password: "pw", here: true, cloud: false };
const GITHUB = { ...DEFAULTS, token: "t", stateRepo: "a/state", codeRepo: "a/code" };
const row = (id, status) => ({ id, title: `Study ${id}`, status, url: TIE, submittedAt: "" });

function memory(initial = {}) {
  const values = structuredClone(initial);
  return {
    values,
    get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, values[key]]))),
    set: async (patch) => void Object.assign(values, structuredClone(patch)),
  };
}

/** The cloud's accounts; `refuse` is an error for every write. */
function cloud(accounts = [], refuse = null) {
  const calls = [];
  const write = (name) => async (_storage, input) => {
    if (refuse) throw refuse;
    calls.push([name, input]);
    if (name === "save" && !input.id) accounts.push({ id: `IEEE_${accounts.length + 2}`, system: "ScholarOne", missing: [], url: input.url, email: input.email });
    if (name === "remove") accounts.splice(accounts.findIndex((account) => account.id === input), 1);
  };
  return {
    calls,
    lock: async (text) => ({ iv: "", data: `locked ${text}` }),
    unlock: async ({ data }) => data.replace("locked ", ""),
    readAccounts: async () => ({ accounts: structuredClone(accounts) }),
    saveAccount: write("save"),
    removeAccount: write("remove"),
  };
}

test("one form adds several journals, and the password is stored locked", async () => {
  const store = memory();
  const { accounts, connected } = await saveAll(store, { ...ADD, urls: [TIE, "https://mc.manuscriptcentral.com/t-ase", `${TIE}?x=1`] }, cloud());
  assert.equal(connected, false);
  assert.deepEqual(accounts.map((account) => [account.login.site, account.slot]), [[SITE, ""], ["mc.manuscriptcentral.com/t-ase", ""]]);
  assert.equal(store.values.logins[SITE].secret.data, "locked pw");
  assert.ok(!JSON.stringify(accounts).includes("pw"), "the page never gets the password back");
});

test("what is missing is said before anything is saved", async () => {
  const wrong = [
    [{ urls: [] }, /没有选期刊/], [{ email: " " }, /邮箱/], [{ password: "" }, /密码/], [{ here: false }, /至少选一种/],
    [{ urls: ["https://www.editorialmanager.com/x/"] }, /只支持 ScholarOne/], [{ urls: ["https://example.com/x"] }, /只支持/],
  ];
  for (const [input, message] of wrong) {
    const store = memory();
    await assert.rejects(saveAll(store, { ...ADD, ...input }, cloud()), message);
    assert.equal(store.values.logins, undefined);
  }
  const store = memory();
  await saveAll(store, ADD, cloud());
  await assert.rejects(saveAll(store, { ...ADD, email: "other@example.com" }, cloud()), /已经有另一组/);
  await assert.rejects(saveAll(store, { ...ADD, slot: "IEEE", email: "other@example.com" }, cloud()), /已经有另一组/);
});

test("changing an account keeps what is left empty and starts it again", async () => {
  const store = memory();
  await saveAll(store, ADD, cloud());
  await record(store, SITE, { error: Object.assign(new Error("拒绝"), { rejected: true }) }, NOW);
  assert.equal(badgeOf(await load(store)).text, "!");
  await saveAll(store, { site: SITE, email: "", password: "new", here: true }, cloud());
  const login = store.values.logins[SITE];
  assert.deepEqual([login.email, login.secret.data, login.rejected, login.problem], ["me@example.com", "locked new", false, ""]);
  assert.deepEqual(dueSites(store.values.logins, 2, NOW, false), [SITE]);
});

test("the same account here and in the cloud is one line", async () => {
  const store = memory({ settings: GITHUB });
  const deps = cloud([{ id: "IEEE", system: "ScholarOne", missing: [], url: "", email: "" }]);
  let { accounts } = await saveAll(store, { ...ADD, cloud: true }, deps);
  assert.deepEqual(accounts.map((account) => [account.login?.site || "", account.slot]), [[SITE, "IEEE_3"], ["", "IEEE"]]);
  // Saving it again changes it instead of adding a second one.
  await saveAll(store, { ...ADD, password: "pw2", cloud: true }, deps);
  assert.deepEqual(deps.calls.map(([, input]) => input.id), ["", "IEEE_3"]);
  ({ accounts } = await removeAll(store, { site: SITE, slot: "IEEE_3" }, deps));
  assert.deepEqual(accounts.map((account) => account.slot), ["IEEE"]);
  assert.deepEqual(store.values.logins, {});
});

test("an account can move to the cloud later without typing the password again", async () => {
  const store = memory({ settings: GITHUB });
  const deps = cloud();
  await saveAll(store, ADD, deps);
  await saveAll(store, { site: SITE, here: true, cloud: true }, deps);
  assert.deepEqual(deps.calls, [["save", { id: "", url: TIE, email: "me@example.com", password: "pw" }]]);
  await saveAll(store, { site: SITE, slot: "IEEE_2", here: false, cloud: true }, deps);
  assert.deepEqual(store.values.logins, {});
  assert.equal(deps.calls.length, 1, "nothing to change in the cloud");
});

test("a cloud account can be checked here as well", async () => {
  const store = memory({ settings: GITHUB });
  const deps = cloud([{ id: "IEEE", system: "ScholarOne", missing: [], url: TIE, email: "me@example.com" }]);
  const { accounts } = await saveAll(store, { ...ADD, slot: "IEEE", cloud: true }, deps);
  assert.deepEqual(accounts.map((account) => [account.login?.site, account.slot]), [[SITE, "IEEE"]]);
  await assert.rejects(saveAll(memory({ settings: GITHUB }), { slot: "IEEE", here: true, cloud: true, password: "pw" }, deps), /哪本期刊/);
});

test("a cloud that refuses does not lose the local account, and removes nothing", async () => {
  const store = memory({ settings: GITHUB });
  const denied = () => Object.assign(new Error("没有权限"), { permission: "Secrets" });
  await assert.rejects(saveAll(store, { ...ADD, cloud: true }, cloud([], denied())), (error) => error.permission === "Secrets" && /本机已保存/.test(error.message));
  await assert.rejects(removeAll(store, { site: SITE, slot: "IEEE" }, cloud([], denied())), /没有权限/);
  assert.ok(store.values.logins[SITE]);
  const answer = await readAll(store, { ...cloud(), readAccounts: async () => Promise.reject(denied()) });
  assert.deepEqual([answer.accounts.length, answer.trouble, answer.permission], [1, "没有权限", "Secrets"]);
});

test("visits are due by the clock, after a failure sooner, after a refusal never", () => {
  const due = (login, hours = 2, asked = false) => dueSites({ [SITE]: login }, hours, NOW, asked).length;
  assert.deepEqual([due({}), due({ triedAt: NOW - HOUR }), due({ triedAt: NOW - 2 * HOUR })], [1, 0, 1]);
  assert.deepEqual([due({ triedAt: NOW - HOUR, problem: "x" }), due({ triedAt: NOW - HOUR / 4, problem: "x" })], [1, 0]);
  assert.deepEqual([due({ rejected: true }), due({ rejected: true }, 2, true)], [0, 0]);
  assert.deepEqual([due({}, 0), due({}, 0, true), due({ triedAt: NOW - 1000 }, 0, true)], [0, 1, 0]);
});

test("unclear failures stop after three, a success starts the count again", async () => {
  const store = memory();
  await saveAll(store, ADD, cloud());
  const unsure = { error: Object.assign(new Error("没有反应"), { unsure: true }) };
  await record(store, SITE, unsure, NOW);
  await record(store, SITE, unsure, NOW);
  assert.equal(store.values.logins[SITE].rejected, false);
  await record(store, SITE, { manuscripts: [] }, NOW);
  assert.equal(store.values.logins[SITE].strikes, 0);
  for (let turn = 0; turn < 3; turn += 1) await record(store, SITE, unsure, NOW);
  assert.equal(store.values.logins[SITE].rejected, true);
  await record(store, SITE, { error: new Error("网站打不开") }, NOW);
  assert.equal((await record(store, "gone", { manuscripts: [row("X-1", "Submitted")] }, NOW)).changes.length, 0);
});

test("the first visit is quiet, later ones report, and both sides report a change once", async () => {
  const store = memory({ settings: GITHUB });
  await saveAll(store, ADD, cloud());
  const file = (status, checked) => ({
    fetchManuscripts: async () => ({ etag: status, data: { "IEEE:id:26-tie-0001": { id: "26-TIE-0001", title: "Study 26-TIE-0001", status, stage: "review", source: "IEEE", url: TIE, last_checked: checked } } }),
    fetchRuns: async () => [],
  });
  assert.equal((await sync(store, NOW, file("Submitted", "2026-12-29 07:00:00"))).changes.length, 0);
  assert.equal((await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Submitted"), row("26-TIE-0002", "Submitted")] }, NOW)).changes.length, 0);
  const { changes } = await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Under Review"), row("26-TIE-0003", "Submitted")] }, NOW + HOUR);
  assert.deepEqual(changes.map(({ type, from, to }) => [type, from, to]), [["status", "Submitted", "Under Review"], ["new", undefined, "Submitted"]]);
  assert.equal((await sync(store, NOW + 2 * HOUR, file("Under Review", "2026-12-29 10:00:00"))).changes.length, 0, "the cloud sees it later");
  assert.equal((await sync(store, NOW + 3 * HOUR, file("Awaiting EIC Decision", "2026-12-29 11:00:00"))).changes.length, 1);
});

test("connecting GitHub later announces neither its papers nor the ones already here", async () => {
  const store = memory();
  await saveAll(store, ADD, cloud());
  await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Submitted")] }, NOW);
  await saveSettings(store, GITHUB);
  const file = { "IEEE:id:tfs-2020-0001": { id: "TFS-2020-0001", title: "An older study", status: "Under Review", source: "IEEE" } };
  const { changes, records } = await sync(store, NOW + HOUR, { fetchManuscripts: async () => ({ etag: "1", data: file }), fetchRuns: async () => [] });
  assert.deepEqual([changes, records.length], [[], 2]);
  assert.equal(badgeOf(await load(store)).text, "");
});

test("GitHub can be left again without losing what the browser found", async () => {
  const store = memory({ settings: GITHUB });
  await saveAll(store, ADD, cloud());
  await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Submitted")] }, NOW);
  await sync(store, NOW, { fetchManuscripts: async () => ({ etag: "1", data: { x: { id: "T-2026-0009", title: "Cloud only", status: "Submitted" } } }), fetchRuns: async () => [] });
  assert.equal(Object.keys(store.values.state.data).length, 2);
  await disconnect(store);
  assert.deepEqual(Object.keys(store.values.state.data), ["IEEE:id:26-tie-0001"]);
  assert.equal(store.values.settings.token, "");
  assert.equal((await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Under Review")] }, NOW + HOUR)).changes.length, 1);
});

test("the settings work without GitHub, and the sample leaves with the first account", async () => {
  const store = memory();
  assert.deepEqual(await saveSettings(store, { hours: "8", minutes: "15", notify: true }), {});
  assert.equal(store.values.settings.hours, 8);
  assert.equal((await saveSettings(store, { hours: "0" })).problem, undefined);
  assert.equal(store.values.settings.hours, 0);
  assert.match((await saveSettings(store, { token: "t" })).problem, /数据仓库/);
  await showDemo(store, true, NOW);
  assert.ok(Object.keys(store.values.state.data).length > 3);
  assert.equal(badgeOf(await load(store)).text, "");
  await saveAll(store, ADD, cloud());
  assert.deepEqual(store.values.state, {});
  // Papers stay when their account is removed; the sample must not replace them.
  await record(store, SITE, { manuscripts: [row("26-TIE-0001", "Submitted")] }, NOW);
  await removeAll(store, { site: SITE, slot: "" }, cloud());
  await showDemo(store, true, NOW);
  assert.deepEqual(Object.keys(store.values.state.data), ["IEEE:id:26-tie-0001"]);
  assert.equal((await readAll(store, cloud())).fresh, false);
  // The same when GitHub comes first.
  const other = memory({ settings: GITHUB });
  await showDemo(other, true, NOW);
  await sync(other, NOW, { fetchManuscripts: async () => ({ etag: "1", data: { x: { id: "T-2026-0009", title: "Real", status: "Submitted" } } }), fetchRuns: async () => [] });
  assert.deepEqual([Object.keys(other.values.state.data), other.values.state.demo, Object.keys(other.values.state.unseen)], [["x"], undefined, []]);
});

test("the cloud is told about good visits only, in the form it understands", async () => {
  // The same records and values as in tests/test_browser_check.py.
  const own = {
    a: { id: "26-TIE-0002", status: "Under Review", url: `${TIE}?PARAMS=xik_1` },
    b: { id: "26-TIE-0001", status: "Major Revision (01-Nov-2026)", url: TIE },
    c: { id: "25-TIE-0001", status: "Accept", url: TIE, archived: true },
    d: { id: "TFS-2026-0001", status: "Submitted", url: "https://mc.manuscriptcentral.com/tfs-ieee" },
  };
  assert.equal(papersText(own, SITE), "26-tie-0001|Major Revision (01-Nov-2026)\n26-tie-0002|Under Review");
  assert.equal(await digest(papersText(own, SITE)), "074aa9757c46296d");
  // What the last look did not show is not vouched for, so the cloud looks itself.
  for (const doubt of [{ missing_since: "2026-12-29T08:00:00.000Z" }, { stale: true }]) {
    assert.notEqual(papersText({ ...own, z: { id: "26-TIE-0009", status: "Submitted", url: TIE } }, SITE), papersText({ ...own, z: { id: "26-TIE-0009", status: "Submitted", url: TIE, ...doubt } }, SITE));
  }
  const logins = { [SITE]: { url: TIE, email: "Me@Example.com", checkedAt: NOW }, "mc.manuscriptcentral.com/tfs-ieee": { url: TIE, email: "me@example.com", checkedAt: NOW, problem: "x" } };
  const store = memory({ settings: GITHUB, state: { own }, logins });
  const sent = [];
  const put = (refusal) => async (_settings, name, value) => {
    sent.push([name, JSON.parse(value)]);
    if (refusal) throw refusal;
  };
  await handOver(store, put(new Error("连不上 GitHub")));
  assert.equal(store.values.state.handover, undefined, "no network says nothing about the token");
  sent.length = 0;
  await handOver(store, put());
  assert.deepEqual(sent, [["BROWSER_CHECK", { every: 2, marks: { [await digest(`${SITE}|me@example.com`)]: [NOW / 1000, "074aa9757c46296d"] } }]]);
  assert.equal(store.values.state.handover, "on");
  await handOver(store, put(Object.assign(new Error("没有权限"), { permission: "Variables" })));
  await handOver(store, put());
  assert.deepEqual([sent.length, store.values.state.handover], [2, "denied"], "a token that may not is not asked again");
  await handOver(memory({ logins }), () => assert.fail("asked without GitHub"));
});
