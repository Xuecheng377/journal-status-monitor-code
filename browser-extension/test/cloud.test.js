import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { OPTIONS, readSettings, resetServer, restore, saveMail, saveOptions, saveSchedule, startNow } from "../src/cloud.js";
import { changeManuscripts, fetchVariables, setVariable, startRun } from "../src/github.js";
import { absorb } from "../src/records.js";
import { STANDARD } from "../src/schedule.js";
import { DEFAULTS, load } from "../src/sync.js";

const NOW = Date.parse("2026-12-29T08:00:00Z");
const TIE = "https://mc.manuscriptcentral.com/tie-ieee";
const GITHUB = { ...DEFAULTS, token: "t", stateRepo: "a/state", codeRepo: "a/code" };
const MAIL = { sender: "me@qq.com", password: "secret-7", receivers: "me@qq.com" };
const KEY = "IEEE:id:26-tie-0001";

function memory(initial = {}) {
  const values = structuredClone({ settings: GITHUB, ...initial });
  return {
    values,
    get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, values[key]]))),
    set: async (patch) => void Object.assign(values, structuredClone(patch)),
  };
}

/** GitHub with these secrets and variables; `log` lists every write. */
function github({ secrets = [], variables = {}, file = {}, runs = [], fail = () => null } = {}) {
  const log = [];
  const write = (kind, apply) => async (_settings, name, value) => {
    const error = fail(kind, name);
    if (error) throw error;
    log.push([kind, name, value].filter((part) => part !== undefined));
    apply(name, value);
  };
  const names = new Set(secrets);
  return {
    log,
    names,
    variables,
    fetchSecretNames: async () => { const error = fail("secrets"); if (error) throw error; return [...names]; },
    fetchPublicKey: async () => ({ key: "k", key_id: "1" }),
    fetchVariables: async () => { const error = fail("variables"); if (error) throw error; return { ...variables }; },
    fetchRuns: async () => runs,
    putSecret: write("secret", (name) => names.add(name)),
    deleteSecret: write("no secret", (name) => names.delete(name)),
    setVariable: write("variable", (name, value) => (variables[name] = value)),
    deleteVariable: write("no variable", (name) => delete variables[name]),
    startRun: async (_settings, mode) => void log.push(["run", mode]),
    changeManuscripts: async (_settings, message, change) => {
      const error = fail("file");
      if (error) throw error;
      const data = change(structuredClone(file));
      log.push(["file", message]);
      return data;
    },
  };
}
const denied = (permission) => Object.assign(new Error("没有权限"), { permission });

test("options, mail and schedule use the names that the monitor reads", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/monitor.yml", import.meta.url), "utf8");
  for (const name of Object.keys(OPTIONS)) assert.ok(workflow.includes(`${name}: \${{ vars.${name} || secrets.${name} }}`), name);
  for (const name of ["EMAIL_SENDER", "EMAIL_PASSWORD", "EMAIL_RECEIVER", "SMTP_SERVER", "SMTP_HOST", "SMTP_PORT"]) assert.ok(workflow.includes(`secrets.${name} `), name);
  const config = readFileSync(new URL("../../config.py", import.meta.url), "utf8");
  for (const [name, standard] of Object.entries(OPTIONS)) {
    if (["true", "false"].includes(standard)) assert.ok(config.includes(`bool_env("${name}", ${standard === "true" ? "True" : "False"})`), name);
  }
  assert.ok(config.includes(`int_env("ALERT_COOLDOWN_HOURS", ${OPTIONS.ALERT_COOLDOWN_HOURS})`));
  assert.deepEqual([...workflow.matchAll(/^ {10}- (\w+)$/gm)].map((match) => match[1]).slice(0, 2), ["normal", "test"], "modes that can be started");
});

test("the page shows what is in force, and one refusal does not hide the rest", async () => {
  const store = memory({ mail: { sender: "me@qq.com", server: "smtp.old.example" } });
  const api = github({ secrets: ["EMAIL_SENDER", "EMAIL_PASSWORD", "SMTP_HOST", "FAIL_ON_EMPTY", "ALERT_COOLDOWN_HOURS"], variables: { ARCHIVE_TERMINAL: "0", ALERT_COOLDOWN_HOURS: "12", CHECK_SCHEDULE: '{"hours":[9],"reportDay":5,"reportHour":9}' } });
  const { mail, schedule, options } = await readSettings(store, api);
  // A server that was only remembered, but is not stored there any more, is not shown.
  assert.deepEqual(mail, { sender: "me@qq.com", receivers: "", server: "", port: "", saved: ["sender", "password"], ownServer: true });
  assert.deepEqual(schedule, { hours: [9], reportDay: 5, reportHour: 9 });
  assert.deepEqual((await load(store)).schedule, schedule);
  assert.deepEqual(options, { values: { ...OPTIONS, ARCHIVE_TERMINAL: "false", ALERT_COOLDOWN_HOURS: "12" }, hidden: ["FAIL_ON_EMPTY"] });

  const half = await readSettings(memory(), github({ secrets: ["EMAIL_SENDER"], fail: (kind) => kind === "variables" && denied("Variables") }));
  assert.deepEqual(half.schedule, { problem: "没有权限", permission: "Variables" });
  assert.deepEqual([half.options.permission, half.mail.saved], ["Variables", ["sender"]]);
  assert.deepEqual((await readSettings(memory(), github())).schedule, STANDARD);
  const shut = memory({ state: { handover: "denied", error: "" } });
  await readSettings(shut, github());
  assert.deepEqual(shut.values.state, { handover: "", error: "" }, "a permission given later is noticed");
  await assert.rejects(readSettings(memory({ settings: DEFAULTS }), github()), /先.*连接 GitHub/);
});

test("mail settings: only changes are sent, and the code is never kept here", async () => {
  const store = memory();
  const api = github();
  await saveMail(store, { ...MAIL, receivers: " me@qq.com，you@example.com ; third@example.com ", server: "", port: "" }, api);
  assert.deepEqual(api.log, [["secret", "EMAIL_SENDER", "me@qq.com"], ["secret", "EMAIL_PASSWORD", "secret-7"], ["secret", "EMAIL_RECEIVER", "me@qq.com,you@example.com,third@example.com"]]);
  assert.deepEqual(store.values.mail, { sender: "me@qq.com", receivers: "me@qq.com,you@example.com,third@example.com" });
  assert.ok(!JSON.stringify(store.values).includes("secret-7"));
  api.log.length = 0;
  await saveMail(store, { sender: "me@qq.com", password: "", receivers: "you@example.com", server: "SMTP.QQ.com", port: "465" }, api);
  assert.deepEqual(api.log, [["secret", "EMAIL_RECEIVER", "you@example.com"], ["secret", "SMTP_SERVER", "smtp.qq.com"], ["secret", "SMTP_PORT", "465"]]);
  await resetServer(store, api);
  assert.deepEqual([store.values.mail, [...api.names]], [{ sender: "me@qq.com", receivers: "you@example.com" }, ["EMAIL_SENDER", "EMAIL_PASSWORD", "EMAIL_RECEIVER"]]);
});

test("mail settings that cannot work are refused before anything is sent", async () => {
  const wrong = [
    [{ sender: "me" }, /发件邮箱不完整/], [{ receivers: "me@qq.com, you" }, /“you”/], [{ server: "smtp qq com" }, /SMTP 服务器/], [{ server: "https://smtp.qq.com" }, /SMTP 服务器/],
    [{ port: "70000" }, /端口/], [{ port: "abc" }, /端口/], [{ password: "" }, /还没有填授权码/], [{ sender: "", receivers: "" }, /还没有填发件邮箱、收件邮箱/],
  ];
  for (const [input, message] of wrong) {
    const api = github();
    await assert.rejects(saveMail(memory(), { ...MAIL, ...input }, api), message);
    assert.deepEqual(api.log, []);
  }
  // The stored code belongs to another address.
  const api = github({ secrets: ["EMAIL_SENDER", "EMAIL_PASSWORD", "EMAIL_RECEIVER"] });
  await assert.rejects(saveMail(memory({ mail: { sender: "me@qq.com" } }), { ...MAIL, sender: "new@163.com", password: "" }, api), /同时填它的授权码/);
  // Not touched is not changed: these were typed elsewhere and cannot be read.
  await saveMail(memory(), { sender: "", password: "", receivers: "", server: "", port: "587" }, api);
  assert.deepEqual(api.log, [["secret", "SMTP_PORT", "587"]]);
});

test("half saved mail settings are said to be so, and saving again completes them", async () => {
  const store = memory();
  let broken = true;
  const api = github({ fail: (kind, name) => broken && name === "EMAIL_RECEIVER" && new Error("连不上 GitHub") });
  await assert.rejects(saveMail(store, MAIL, api), /只保存了一部分/);
  broken = false;
  await saveMail(store, MAIL, api);
  assert.deepEqual([...api.names], ["EMAIL_SENDER", "EMAIL_PASSWORD", "EMAIL_RECEIVER"]);
});

test("options become variables, which win over the old secrets", async () => {
  const api = github({ secrets: ["FAIL_ON_EMPTY", "TERMINAL_STATUS_KEYWORDS"], variables: { ALERT_COOLDOWN_HOURS: "12" } });
  await saveOptions(memory(), { ...OPTIONS, ALERT_COOLDOWN_HOURS: "12", NOTIFY_ON_FIRST_SEEN: "false" }, api);
  assert.deepEqual(api.log, [["variable", "NOTIFY_ON_FIRST_SEEN", "false"], ["variable", "FAIL_ON_EMPTY", "true"], ["no secret", "TERMINAL_STATUS_KEYWORDS"]]);
  api.log.length = 0;
  await saveOptions(memory(), { ...OPTIONS, ALERT_COOLDOWN_HOURS: "12", NOTIFY_ON_FIRST_SEEN: "false", TERMINAL_STATUS_KEYWORDS: " accept，reject , " }, api);
  assert.deepEqual(api.log, [["variable", "TERMINAL_STATUS_KEYWORDS", "accept,reject"]]);
  api.log.length = 0;
  await saveOptions(memory(), { ...OPTIONS, ALERT_COOLDOWN_HOURS: "12", NOTIFY_ON_FIRST_SEEN: "false" }, api);
  assert.deepEqual(api.log, [["no variable", "TERMINAL_STATUS_KEYWORDS"]]);
  api.log.length = 0;
  await saveOptions(memory(), { ...OPTIONS, ALERT_COOLDOWN_HOURS: "12", NOTIFY_ON_FIRST_SEEN: "false", ALLOW_EMPTY_ACCOUNTS: "IEEE#2；Elsevier，" }, api);
  assert.deepEqual(api.log, [["variable", "ALLOW_EMPTY_ACCOUNTS", "IEEE#2,Elsevier"]]);
  await assert.rejects(saveOptions(memory(), { ...OPTIONS, ALERT_COOLDOWN_HOURS: "often" }, api), /整数/);
});

test("the schedule is saved in the form the Worker reads; a run is started as asked", async () => {
  const store = memory();
  const api = github();
  await saveSchedule(store, { hours: [20, 8], reportDay: 5, reportHour: 8 }, api);
  assert.deepEqual(api.log, [["variable", "CHECK_SCHEDULE", '{"hours":[8,20],"reportDay":5,"reportHour":8}']]);
  assert.deepEqual((await load(store)).schedule.hours, [8, 20]);
  await assert.rejects(saveSchedule(store, { hours: [], reportDay: 1, reportHour: 8 }, api), /至少选一个/);
  await startNow(store, "normal", api);
  await startNow(store, "test", api);
  assert.deepEqual(api.log.slice(1), [["run", "normal"], ["run", "test"]]);
});

const ended = (checked) => ({ id: "26-TIE-0001", title: "Study", status: "Accept", url: TIE, archived: true, archived_at: "x", archive_reason: "terminal_status", first_seen: "2026-12-01 00:00:00", last_checked: checked, history: [] });

test("an ended paper is watched again on both sides until its status changes", async () => {
  const cloud = { [KEY]: ended("2026-12-28 00:00:00"), other: { ...ended("2026-12-28 00:00:00"), id: "26-TIE-0002" } };
  const own = { [KEY]: ended("2026-12-29T00:00:00.000Z") };
  const store = memory({ state: { cloud, own, etag: "e" } });
  const api = github({ file: cloud });
  await restore(store, KEY, NOW, api);
  const { state } = store.values;
  const { archived, archived_at: at, archive_reason: reason, ...rest } = state.cloud[KEY];
  assert.deepEqual([archived, at, reason], [undefined, undefined, undefined]);
  assert.deepEqual([rest.archive_suppressed, rest.suppress_until_status, rest.unarchived_at, rest.last_checked], [true, "Accept", "2026-12-29 08:00:00", "2026-12-29 08:00:00"]);
  assert.deepEqual([state.cloud.other.archived, state.data[KEY].archived || false, state.etag, state.unseen], [true, false, "", {}]);
  assert.match(api.log[0][1], /\[skip ci\]/);
  // The next look sees the same status: still watched. A new final status ends it.
  const seen = (status, before) => absorb(before, [{ id: "26-TIE-0001", title: "Study", status, url: TIE, submittedAt: "" }], NOW + 1)[KEY];
  const same = seen("Accept", state.own);
  assert.deepEqual([same.archived, same.archive_suppressed], [false, true]);
  assert.equal(seen("Accept", { [KEY]: same }).archived, false);
  const changed = seen("Reject", { [KEY]: same });
  assert.deepEqual([changed.archived, changed.archive_suppressed], [true, undefined]);
});

test("restoring changes nothing here when the cloud refuses or is at work", async () => {
  const cloud = { [KEY]: ended("2026-12-28 00:00:00") };
  const before = { cloud, own: { [KEY]: ended("2026-12-29T00:00:00.000Z") } };
  const cases = [
    [{ file: cloud, fail: (kind) => kind === "file" && denied("Contents") }, /没有权限/],
    [{ file: cloud, runs: [{ at: 1, title: "", conclusion: null }] }, /正在检查/],
    [{ file: {} }, /已经没有这篇稿件/],
  ];
  for (const [parts, message] of cases) {
    const store = memory({ state: before });
    const api = github(parts);
    await assert.rejects(restore(store, KEY, NOW, api), message);
    assert.deepEqual([store.values.state, api.log], [before, []]);
  }
  await assert.rejects(restore(memory({ state: { cloud: {} } }), KEY, NOW, github()), /没有结束/);
  // Known to this browser alone: GitHub is not asked.
  const alone = memory({ settings: DEFAULTS, state: { own: before.own } });
  await restore(alone, KEY, NOW, { fetchRuns: assert.fail, changeManuscripts: assert.fail });
  assert.equal(alone.values.state.data[KEY].archived, false);
});

// ------------------------------------------------------------- src/github.js
async function answering(replies, task) {
  const asked = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, { method = "GET", body }) => {
    asked.push([method, url.replace("https://api.github.com/repos/", ""), body && JSON.parse(body)]);
    const [status, content, headers] = replies.shift();
    return new Response(content === undefined ? null : JSON.stringify(content), { status, headers });
  };
  try {
    return { result: await task(), asked };
  } catch (error) {
    return { error, asked };
  } finally {
    globalThis.fetch = real;
  }
}

test("all pages of variables are read, and a new one is created", async () => {
  const page = (from, length) => ({ total_count: 31, variables: Array.from({ length }, (_, index) => ({ name: `V${from + index}`, value: "x" })) });
  const { result } = await answering([[200, page(0, 30)], [200, page(30, 1)]], () => fetchVariables(GITHUB));
  assert.equal(Object.keys(result).length, 31);
  const created = await answering([[404, {}], [201, {}]], () => setVariable(GITHUB, "A", "1"));
  assert.deepEqual(created.asked.map(([method, path]) => [method, path]), [["PATCH", "a/code/actions/variables/A"], ["POST", "a/code/actions/variables"]]);
  const refused = await answering([[403, {}]], () => setVariable(GITHUB, "A", "1"));
  assert.deepEqual([refused.error.permission, refused.asked.length], ["Variables", 1]);
  assert.equal((await answering([[401, {}]], () => setVariable(GITHUB, "A", "1"))).error.permission, "");
});

test("a refusal tells which token it was and what GitHub said", async () => {
  const headers = { "github-authentication-token-expiration": "2027-12-29 04:00:00 UTC" };
  const { error } = await answering([[403, { message: "Resource not accessible" }, headers]], () => fetchVariables(GITHUB));
  assert.equal(error.message, "扩展里存的 Token（2027-12-29 到期）没有 a/code 的 Variables 读写权限（GitHub 回答 403：Resource not accessible）");
  const bare = await answering([[404]], () => fetchVariables(GITHUB));
  assert.equal(bare.error.message, "扩展里存的 Token 没有 a/code 的 Variables 读写权限（GitHub 回答 404）");
});

test("the manuscript file keeps its characters and form, and a clash is tried once more", async () => {
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64").replace(/(.{20})/g, "$1\n");
  const file = (data, sha) => [200, { sha, content: encode(data) }];
  const change = (data) => ({ ...data, b: "稿件 é 😀" });
  const { result, asked } = await answering([file({ a: "旧" }, "1"), [409, {}], file({ a: "新" }, "2"), [200, {}]], () => changeManuscripts(GITHUB, "m", change));
  assert.deepEqual(result, { a: "新", b: "稿件 é 😀" });
  assert.equal(asked[3][2].sha, "2");
  assert.equal(Buffer.from(asked[3][2].content, "base64").toString("utf8"), '{\n  "a": "新",\n  "b": "稿件 é 😀"\n}\n');
  const again = await answering([file({}, "1"), [409, {}], file({}, "2"), [409, {}]], () => changeManuscripts(GITHUB, "m", change));
  assert.match(again.error.message, /409/);
  const refused = await answering([file({}, "1"), [403, {}]], () => changeManuscripts(GITHUB, "m", change));
  assert.equal(refused.error.permission, "Contents");
});

test("starting a run needs the Actions permission", async () => {
  const { asked } = await answering([[204]], () => startRun(GITHUB, "test"));
  assert.deepEqual(asked, [["POST", "a/code/actions/workflows/monitor.yml/dispatches", { ref: "main", inputs: { mode: "test", window: "manual" } }]]);
  assert.equal((await answering([[403, {}]], () => startRun(GITHUB, "normal"))).error.permission, "Actions");
  assert.match((await answering([[422, {}]], () => startRun(GITHUB, "normal"))).error.message, /main 分支/);
});
