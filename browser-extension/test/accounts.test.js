import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { API, checkUrl, listAccounts, readAccounts, removeAccount, saveAccount } from "../src/accounts.js";
import { blake2b, seal } from "../src/seal.js";
import { DEFAULTS as EMPTY } from "../src/sync.js";

const TIE = "https://mc.manuscriptcentral.com/tie-ieee";
const DEFAULTS = { ...EMPTY, stateRepo: "someone/state", codeRepo: "someone/monitor" };
const NEW = { url: TIE, email: "me@example.com", password: "p@ss word" };

function memory(initial = {}) {
  const values = structuredClone({ settings: { ...DEFAULTS, token: "t" }, ...initial });
  return {
    values,
    get: async (keys) => structuredClone(Object.fromEntries(keys.map((key) => [key, values[key]]))),
    set: async (patch) => void Object.assign(values, structuredClone(patch)),
  };
}

/** GitHub Secrets. `fail(action, name)` may return an error to throw. */
function vault(names = [], fail = () => null) {
  const stored = new Map(names.map((name) => [name, "old"]));
  const check = (action, name) => {
    const error = fail(action, name);
    if (error) throw error;
  };
  return {
    stored,
    fetchSecretNames: async () => [...stored.keys()],
    fetchPublicKey: async () => ({ key: "k", key_id: "1" }),
    putSecret: async (_settings, name, value) => (check("put", name), void stored.set(name, value)),
    deleteSecret: async (_settings, name) => (check("delete", name), void stored.delete(name)),
  };
}
const full = (id) => [`${id}_URL`, `${id}_EMAIL`, `${id}_PASSWORD`];
const refused = () => Object.assign(new Error("没有权限"), { refused: true, permission: "Secrets" });

test("only addresses the monitor can sign in to are accepted", () => {
  assert.deepEqual(checkUrl(` ${TIE}?PARAMS=xik_secret#top `), { system: "IEEE", url: TIE });
  assert.deepEqual(checkUrl(`${TIE}/login`), { system: "IEEE", url: TIE });
  assert.equal(checkUrl("https://www.editorialmanager.com/ejcon/default2.aspx").system, "ELSEVIER");
  assert.match(checkUrl("mc.manuscriptcentral.com/tie-ieee").problem, /https/);
  assert.match(checkUrl("http://mc.manuscriptcentral.com/tie-ieee").problem, /https/);
  assert.match(checkUrl("https://mc.manuscriptcentral.com").problem, /期刊代号/);
  assert.match(checkUrl("https://manuscriptcentral.com.evil.example/tie-ieee").problem, /只支持/);
  assert.match(checkUrl("https://evilmanuscriptcentral.com/tie-ieee").problem, /只支持/);
});

test("the names and hosts are the ones the monitor reads", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/monitor.yml", import.meta.url), "utf8");
  const config = readFileSync(new URL("../../config.py", import.meta.url), "utf8");
  const names = [...workflow.matchAll(/secrets\.((?:IEEE|ELSEVIER)\w*)/g)].map((match) => match[1]);
  const ids = listAccounts(names).filter((account) => !account.missing.length).map((account) => account.id);
  assert.equal(ids.length, 10);
  assert.equal(names.length, 30);
  for (const host of ["manuscriptcentral.com", "scholarone.com", "editorialmanager.com"]) assert.ok(config.includes(`"${host}"`), host);
});

test("a new account takes the first free slot and its password is not kept here", async () => {
  const store = memory();
  const github = vault([...full("IEEE"), "EMAIL_SENDER"]);
  const { accounts } = await saveAccount(store, NEW, github);
  assert.deepEqual(accounts.map((account) => account.id), ["IEEE", "IEEE_2"]);
  assert.deepEqual([github.stored.get("IEEE_2_URL"), github.stored.get("IEEE_2_EMAIL"), github.stored.get("IEEE_2_PASSWORD")], [TIE, "me@example.com", "p@ss word"]);
  assert.equal(github.stored.get("IEEE_PASSWORD"), "old");
  assert.deepEqual(store.values.accounts, { IEEE_2: { url: TIE, email: "me@example.com" } });
  assert.ok(!JSON.stringify(store.values).includes("p@ss"));
  await assert.rejects(saveAccount(store, NEW, github), /已经有了/);
});

test("a half filled slot is not reused, and a full house is explained", async () => {
  const github = vault(["IEEE_URL", ...full("IEEE_2")]);
  await saveAccount(memory(), NEW, github);
  assert.ok(github.stored.has("IEEE_3_PASSWORD"));
  const taken = vault(["IEEE", "IEEE_2", "IEEE_3", "IEEE_4", "IEEE_5"].flatMap(full));
  await assert.rejects(saveAccount(memory(), NEW, taken), /最多 5 组/);
});

test("nothing is written while something is missing", async () => {
  const github = vault([], (action) => assert.fail(action));
  await assert.rejects(saveAccount(memory(), { ...NEW, password: " " }, github), /还没有填密码/);
  await assert.rejects(saveAccount(memory(), { url: "", email: "", password: "" }, github), /网址、邮箱、密码/);
  await assert.rejects(saveAccount(memory({ settings: DEFAULTS }), NEW, github), /先在“设置”里连接/);
});

test("a change writes only what was filled in", async () => {
  const store = memory({ accounts: { IEEE: { url: TIE, email: "me@example.com" } } });
  const github = vault(full("IEEE"));
  await saveAccount(store, { id: "IEEE", url: "", email: "", password: "new" }, github);
  assert.deepEqual([...github.stored.values()], ["old", "old", "new"]);
  assert.equal(store.values.accounts.IEEE.url, TIE);
  await assert.rejects(saveAccount(store, { id: "IEEE", url: "https://www.editorialmanager.com/ejcon/" }, github), /另外添加/);
  // A half account cannot be saved until the rest is there.
  await assert.rejects(saveAccount(memory(), { id: "IEEE", email: "a@b.c" }, vault(["IEEE_URL"])), /还没有填密码/);
});

test("a new account that fails half way is taken back", async () => {
  const github = vault(full("IEEE"), (action, name) => action === "put" && name.endsWith("_URL") && new Error("连不上 GitHub"));
  const store = memory();
  await assert.rejects(saveAccount(store, NEW, github), /这次没有保存/);
  assert.deepEqual([...github.stored.keys()], full("IEEE"));
  assert.equal(store.values.accounts, undefined);
});

test("what cannot be taken back is said plainly", async () => {
  const github = vault([], (action, name) => (action === "delete" || name.endsWith("_URL")) && new Error("连不上 GitHub"));
  await assert.rejects(saveAccount(memory(), NEW, github), /只写进了一半/);
  const edit = vault(full("IEEE"), (_action, name) => name.endsWith("_URL") && new Error("连不上 GitHub"));
  await assert.rejects(saveAccount(memory(), { ...NEW, id: "IEEE" }, edit), /可能只改了一部分/);
  assert.equal(edit.stored.size, 3, "an existing account is never deleted by a failed change");
});

test("a token without the permission is a plain refusal, not a half account", async () => {
  const error = await saveAccount(memory(), NEW, vault([], refused)).catch((reason) => reason);
  assert.equal(error.message, "没有权限");
  assert.equal(error.permission, "Secrets");
});

test("deleting removes the whole account but never the last one", async () => {
  const store = memory({ accounts: { IEEE_2: { url: TIE, email: "me@example.com" } } });
  const github = vault([...full("IEEE"), ...full("IEEE_2"), "EMAIL_PASSWORD"]);
  const { accounts } = await removeAccount(store, "IEEE_2", github);
  assert.deepEqual(accounts.map((account) => account.id), ["IEEE"]);
  assert.deepEqual([...github.stored.keys()], [...full("IEEE"), "EMAIL_PASSWORD"]);
  assert.deepEqual(store.values.accounts, {});
  await assert.rejects(removeAccount(store, "IEEE", github), /至少要留一组/);
  await assert.rejects(removeAccount(store, "EMAIL", github), /没有这组/);
  assert.equal((await readAccounts(store, github)).accounts.length, 1);
});

test("the real calls send ciphertext to the monitor repository only", async () => {
  const { nacl } = globalThis;
  const pair = nacl.box.keyPair();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, { method = "GET", body } = {}) => {
    calls.push({ url, method, body });
    if (url.includes("per_page")) return Response.json({ secrets: [] });
    if (url.endsWith("/public-key")) return Response.json({ key: Buffer.from(pair.publicKey).toString("base64"), key_id: "42" });
    return new Response(null, { status: 201 });
  };
  try {
    await saveAccount(memory(), NEW, API);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(calls.every((call) => call.url.startsWith(`https://api.github.com/repos/${DEFAULTS.codeRepo}/actions/secrets`)));
  const puts = calls.filter((call) => call.method === "PUT");
  assert.deepEqual(puts.map((call) => call.url.split("/").at(-1)).sort(), full("IEEE").sort());
  assert.ok(!calls.some((call) => call.body?.includes("p@ss") || call.body?.includes("me@example.com")));
  assert.equal(JSON.parse(puts[0].body).key_id, "42");
  // GitHub, holding the private key, gets the original text back.
  const opened = puts.map((call) => {
    const sealed = Uint8Array.from(Buffer.from(JSON.parse(call.body).encrypted_value, "base64"));
    const from = sealed.slice(0, 32);
    const nonce = blake2b(Uint8Array.from([...from, ...pair.publicKey]), 24);
    return new TextDecoder().decode(nacl.box.open(sealed.slice(32), nonce, from, pair.secretKey));
  });
  assert.deepEqual(opened.sort(), [NEW.url, NEW.email, NEW.password].sort());
});

test("BLAKE2b agrees with Node's own", () => {
  for (let length = 0; length <= 128; length += 1) {
    const input = randomBytes(length);
    assert.equal(Buffer.from(blake2b(input, 64)).toString("hex"), createHash("blake2b512").update(input).digest("hex"));
  }
  assert.throws(() => blake2b(new Uint8Array(129), 24));
  assert.throws(() => seal("x", btoa("short")), /公钥/);
});
