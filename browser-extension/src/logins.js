// The accounts this computer signs in with, and one list of them together with
// the accounts of the cloud monitor (accounts.js).
//
// storage.local: logins {site: {url, email, secret, triedAt, checkedAt, count,
//   problem, rejected, strikes}}; `site` is "mc.manuscriptcentral.com/tie-ieee"
//   and `secret` the locked password (vault.js).

import { checkUrl, readAccounts, removeAccount, saveAccount } from "./accounts.js";
import { siteOf } from "./journals.js";
import { absorb } from "./records.js";
import { advance, load } from "./sync.js";
import { lock, unlock } from "./vault.js";

const HOUR = 60 * 60 * 1000;
const RETRY = HOUR / 2;
const ASKED = 60 * 1000;
// A site may lock an account after a few wrong passwords.
const STRIKES = 3;

export const DEPS = { lock, unlock, readAccounts, saveAccount, removeAccount };

/** Sites to look at now. `asked`: the user pressed the button. */
export function dueSites(logins, hours, now, asked) {
  return Object.keys(logins).filter((site) => {
    const { triedAt = 0, problem, rejected } = logins[site];
    if (rejected) return false;
    if (asked) return now - triedAt > ASKED;
    return hours > 0 && now - triedAt >= (problem ? RETRY : hours * HOUR);
  });
}

/** Keeps the result of one visit. Returns {changes, records} like `sync`. */
export async function record(storage, site, { manuscripts, error }, now) {
  const { logins, state } = await load(storage);
  const login = logins[site];
  if (!login) return { changes: [], records: [] };
  if (error) {
    const strikes = (login.strikes || 0) + (error.unsure ? 1 : 0);
    const rejected = Boolean(error.rejected) || strikes >= STRIKES;
    await storage.set({ logins: { ...logins, [site]: { ...login, triedAt: now, problem: error.message, strikes, rejected } } });
    return { changes: [], records: [] };
  }
  const result = advance(state, { own: absorb(state.own, manuscripts, now, site) }, now, !login.checkedAt);
  const done = { ...login, triedAt: now, checkedAt: now, count: manuscripts.length, problem: "", strikes: 0, rejected: false };
  await storage.set({ logins: { ...logins, [site]: done }, state: { ...result.next, waiting: "" } });
  return result;
}

// ------------------------------------------------------------------ one list
const sameAccount = (login, account) =>
  Boolean(account.url) && siteOf(account.url) === siteOf(login.url) && account.email.toLowerCase() === login.email.toLowerCase();

/** [{url, email, system, login, slot, missing}]: `login` here, `slot` in the cloud. */
export function joinAccounts(logins, accounts) {
  const left = [...accounts];
  const mine = Object.entries(logins).map(([site, { secret: _secret, ...login }]) => {
    const index = left.findIndex((account) => sameAccount(login, account));
    const [account] = index < 0 ? [] : left.splice(index, 1);
    return { url: login.url, email: login.email, system: "ScholarOne", login: { site, ...login }, slot: account?.id || "", missing: account?.missing || [] };
  });
  return [...mine, ...left.map(({ id, ...account }) => ({ ...account, login: null, slot: id }))];
}

/** The list, whether the cloud can be reached or not. `fresh`: nothing was ever read. */
export async function readAll(storage, deps = DEPS) {
  const { settings, state, logins } = await load(storage);
  const connected = Boolean(settings.token && settings.codeRepo);
  let accounts = [];
  let trouble = {};
  if (connected) {
    try {
      ({ accounts } = await deps.readAccounts(storage));
    } catch (error) {
      trouble = { trouble: error.message, permission: error.permission || "" };
    }
  }
  return { connected, fresh: !connected && !state.data, accounts: joinAccounts(logins, accounts), ...trouble };
}

async function putLogin(storage, { url, email, password }, deps) {
  const { logins, state } = await load(storage);
  const site = siteOf(url);
  const old = logins[site];
  const login = { ...old, url, email: email || old?.email, secret: password ? await deps.lock(password) : old?.secret, triedAt: 0, problem: "", strikes: 0, rejected: false };
  if (!login.email) throw new Error("还没有填邮箱");
  if (!login.secret) throw new Error("还没有填密码");
  await storage.set({ logins: { ...logins, [site]: login }, ...(state.demo && { state: {} }) });
}

async function dropLogin(storage, site) {
  const { logins } = await load(storage);
  const { [site]: _gone, ...rest } = logins;
  await storage.set({ logins: rest });
}

/**
 * Adds one account for each of `input.urls`, or changes the one named by
 * `input.site` (here) and `input.slot` (cloud). `here` and `cloud` say where it
 * is to be used.
 */
export async function saveAll(storage, input, deps = DEPS) {
  const email = String(input.email || "").trim();
  const password = String(input.password || "").trim();
  const { site = "", slot = "", here, cloud } = input;
  if (!here && !cloud) throw new Error("至少选一种检查方式");
  const { logins, settings } = await load(storage);
  const editing = Boolean(site || slot);

  const urls = [];
  for (const value of input.urls || []) {
    const checked = checkUrl(value);
    if (checked.problem) throw new Error(checked.problem);
    if (here && (checked.system !== "IEEE" || !/(^|\.)manuscriptcentral\.com$/.test(new URL(checked.url).hostname))) {
      throw new Error("浏览器检查只支持 ScholarOne（manuscriptcentral.com），其他系统请只选 GitHub");
    }
    if (!urls.includes(checked.url)) urls.push(checked.url);
  }
  if (!urls.length && !editing) throw new Error("还没有选期刊");
  if (!urls.length && here && !site) throw new Error("请选一下这是哪本期刊");
  if (urls.length > 1 && editing) throw new Error("修改时只能选一本期刊");
  if (!editing && !email) throw new Error("还没有填邮箱");
  if (!editing && !password) throw new Error("还没有填密码");
  if (here) {
    const taken = urls.find((url) => {
      const other = siteOf(url) !== site && logins[siteOf(url)];
      return other && other.email.toLowerCase() !== email.toLowerCase();
    });
    if (taken) throw new Error("这本期刊在这台电脑上已经有另一组账号了，要换请点它的“修改”");
  }

  if (here) for (const url of urls.length ? urls : [logins[site].url]) await putLogin(storage, { url, email, password }, deps);
  if (cloud) {
    try {
      if (editing) {
        // The cloud needs the password too; what is kept here can be passed on.
        const known = !slot && site ? logins[site] : null;
        const values = { id: slot, url: urls[0] || known?.url || "", email: email || known?.email || "", password: password || (known ? await deps.unlock(known.secret) : "") };
        if (values.url || values.email || values.password) await deps.saveAccount(storage, values);
      } else {
        const { accounts } = await deps.readAccounts(storage);
        for (const url of urls) {
          const same = accounts.find((account) => sameAccount({ url, email }, account));
          await deps.saveAccount(storage, { id: same?.id || "", url, email, password });
        }
      }
    } catch (error) {
      if (here) error.message = `本机已保存，GitHub 没有保存：${error.message}`;
      throw error;
    }
  }
  if (editing && !cloud && slot && settings.token) await deps.removeAccount(storage, slot);
  if (editing && !here && site) await dropLogin(storage, site);
  return readAll(storage, deps);
}

/** Removes an account in both places. If the cloud refuses, nothing is removed. */
export async function removeAll(storage, { site, slot }, deps = DEPS) {
  if (slot) await deps.removeAccount(storage, slot);
  if (site) await dropLogin(storage, site);
  return readAll(storage, deps);
}
