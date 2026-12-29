// The submission accounts the cloud monitor signs in with.
//
// Each one is three GitHub Secrets, e.g. IEEE_2_URL / _EMAIL / _PASSWORD. The
// monitor refuses to run at all while a set is incomplete, so nothing here may
// leave half an account behind without saying so.
//
// storage.local: accounts {id: {url, email}} - only to show them again, because
// GitHub never gives a secret back. The password is not stored.

import { deleteSecret, fetchPublicKey, fetchSecretNames, putSecret } from "./github.js";
import { load } from "./sync.js";

const SLOTS = 5;
const FIELDS = { URL: "网址", EMAIL: "邮箱", PASSWORD: "密码" };
// The secret names are the monitor's; "IEEE" stands for every ScholarOne site.
const SYSTEMS = {
  IEEE: { label: "ScholarOne", hosts: ["manuscriptcentral.com", "scholarone.com"] },
  ELSEVIER: { label: "Editorial Manager", hosts: ["editorialmanager.com"] },
};
const IDS = Object.keys(SYSTEMS).flatMap((prefix) =>
  Array.from({ length: SLOTS }, (_, index) => (index ? `${prefix}_${index + 1}` : prefix)),
);
const systemOf = (id) => id.split("_")[0];

export const API = { deleteSecret, fetchPublicKey, fetchSecretNames, putSecret };

/** The login page of one journal, or a message for the user. */
export function checkUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    return { problem: "网址不完整，要以 https:// 开头" };
  }
  if (url.protocol !== "https:") return { problem: "网址要以 https:// 开头" };
  const system = Object.keys(SYSTEMS).find((prefix) =>
    SYSTEMS[prefix].hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`)),
  );
  if (!system) {
    return { problem: "目前只支持 ScholarOne（manuscriptcentral.com）和 Editorial Manager（editorialmanager.com）" };
  }
  const [site] = url.pathname.split("/").filter(Boolean);
  if (!site) return { problem: "网址里要带期刊代号，例如 https://mc.manuscriptcentral.com/tie-ieee" };
  // A copied address often carries a session that is no use to anyone else.
  return { system, url: system === "IEEE" ? `${url.origin}/${site}` : url.origin + url.pathname };
}

/** Accounts found among the secret names; `missing` lists what a half one lacks. */
export function listAccounts(names, notes = {}) {
  const known = new Set(names);
  return IDS.map((id) => {
    const missing = Object.keys(FIELDS).filter((field) => !known.has(`${id}_${field}`));
    return { id, system: SYSTEMS[systemOf(id)].label, missing: missing.map((field) => FIELDS[field]), url: "", email: "", ...notes[id] };
  }).filter((account) => account.missing.length < Object.keys(FIELDS).length);
}

async function open(storage) {
  const { settings } = await load(storage);
  if (!settings.token) throw new Error("请先在“设置”里连接 GitHub");
  if (!settings.codeRepo) throw new Error("请先在“设置”里填监控仓库");
  const { accounts: notes = {} } = await storage.get(["accounts"]);
  return { settings, notes };
}

export async function readAccounts(storage, api = API) {
  const { settings, notes } = await open(storage);
  return { accounts: listAccounts(await api.fetchSecretNames(settings), notes) };
}

/**
 * Adds an account, or changes the one named by `input.id`; there an empty field
 * keeps what is already stored.
 */
export async function saveAccount(storage, input, api = API) {
  const { settings, notes } = await open(storage);
  const names = await api.fetchSecretNames(settings);
  const known = new Set(names);
  const values = { PASSWORD: String(input.password || "").trim(), EMAIL: String(input.email || "").trim(), URL: "" };
  let { id } = input;
  let system = id && systemOf(id);
  if (String(input.url || "").trim()) {
    const checked = checkUrl(input.url);
    if (checked.problem) throw new Error(checked.problem);
    if (id && checked.system !== system) throw new Error("这个网址属于另一种投稿系统，请另外添加一组账号");
    system = checked.system;
    values.URL = checked.url;
  }
  const lacking = Object.keys(FIELDS).filter((field) => !values[field] && !(id && known.has(`${id}_${field}`)));
  if (lacking.length) throw new Error(`还没有填${lacking.map((field) => FIELDS[field]).join("、")}`);
  if (!id) {
    const same = Object.entries(notes).find(([, note]) => note.url === values.URL && note.email === values.EMAIL);
    if (same && known.has(`${same[0]}_URL`)) throw new Error("这组账号已经有了，要换密码请点它的“修改”");
    id = IDS.find((slot) => systemOf(slot) === system && Object.keys(FIELDS).every((field) => !known.has(`${slot}_${field}`)));
    if (!id) throw new Error(`${SYSTEMS[system].label} 最多 ${SLOTS} 组账号，请先删除不用的`);
  }

  const publicKey = await api.fetchPublicKey(settings);
  const written = [];
  try {
    for (const [field, value] of Object.entries(values).filter(([, item]) => item)) {
      const name = `${id}_${field}`;
      await api.putSecret(settings, name, value, publicKey).catch((error) => {
        // Without a clear refusal, e.g. after a timeout, it may have arrived.
        if (!error.refused) written.push(name);
        throw error;
      });
      written.push(name);
    }
  } catch (error) {
    const added = written.filter((name) => !known.has(name));
    const left = [];
    for (const name of added) await api.deleteSecret(settings, name).catch(() => left.push(name));
    if (left.length) {
      throw new Error(`${error.message}。这组账号只写进了一半，会让云端检查失败：请再保存一次，或把它删除`);
    }
    if (written.length > added.length) throw new Error(`${error.message}。可能只改了一部分，请再保存一次`);
    if (error.permission) throw error;
    throw new Error(`${error.message}。这次没有保存，请再试一次`);
  }
  const { url = "", email = "" } = notes[id] || {};
  const next = { ...notes, [id]: { url: values.URL || url, email: values.EMAIL || email } };
  await storage.set({ accounts: next });
  return { accounts: listAccounts([...names, ...written], next) };
}

export async function removeAccount(storage, id, api = API) {
  const { settings, notes } = await open(storage);
  if (!IDS.includes(id)) throw new Error("没有这组账号");
  const names = await api.fetchSecretNames(settings);
  const others = listAccounts(names).filter((account) => account.id !== id && !account.missing.length);
  if (!others.length) throw new Error("至少要留一组完整的账号，否则云端检查会失败");
  const mine = names.filter((name) => Object.keys(FIELDS).some((field) => name === `${id}_${field}`));
  try {
    for (const name of mine) await api.deleteSecret(settings, name);
  } catch (error) {
    throw new Error(`${error.message}。可能只删了一部分，会让云端检查失败：请再删除一次`);
  }
  const { [id]: _gone, ...rest } = notes;
  await storage.set({ accounts: rest });
  return { accounts: listAccounts(names.filter((name) => !mine.includes(name)), rest) };
}
