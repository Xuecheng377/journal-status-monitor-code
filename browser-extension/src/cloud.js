// The settings of the cloud monitor, and the buttons that start something there.
//
// Mail settings are GitHub Secrets: they can be written but never read back, so
// what was typed here is also kept in storage.local `mail` {sender, receivers,
// server, port}; the password is not. Options and the schedule are repository
// variables, which can be read, so the page shows what is really in force.

import { changeManuscripts, deleteSecret, deleteVariable, fetchPublicKey, fetchRuns, fetchSecretNames, fetchVariables, putSecret, setVariable, startRun } from "./github.js";
import { resume } from "./records.js";
import { checkSchedule, parseSchedule, SCHEDULE, STANDARD } from "./schedule.js";
import { advance, load } from "./sync.js";

export const API = { changeManuscripts, deleteSecret, deleteVariable, fetchPublicKey, fetchRuns, fetchSecretNames, fetchVariables, putSecret, setVariable, startRun };

/** What the monitor assumes without a value (config.py). */
export const OPTIONS = {
  ARCHIVE_TERMINAL: "true",
  INCLUDE_ARCHIVED_IN_REPORT: "false",
  NOTIFY_ON_FIRST_SEEN: "true",
  FAIL_ON_EMPTY: "true",
  ALERT_COOLDOWN_HOURS: "6",
  TERMINAL_STATUS_KEYWORDS: "",
  ALLOW_EMPTY_ACCOUNTS: "",
};
const LISTS = ["TERMINAL_STATUS_KEYWORDS", "ALLOW_EMPTY_ACCOUNTS"];
const MAIL = { sender: "EMAIL_SENDER", password: "EMAIL_PASSWORD", receivers: "EMAIL_RECEIVER", server: "SMTP_SERVER", port: "SMTP_PORT" };
const SERVER = ["SMTP_SERVER", "SMTP_HOST", "SMTP_PORT"];
const ADDRESS = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

async function open(storage) {
  const { settings, state } = await load(storage);
  if (!settings.token) throw new Error("请先在“设置”里连接 GitHub");
  if (!settings.codeRepo) throw new Error("请先在“设置”里填监控仓库");
  const { mail = {} } = await storage.get(["mail"]);
  return { settings, mail, state };
}

/** {mail, schedule, options} for the page; each may be a {problem} without hiding the others. */
export async function readSettings(storage, api = API) {
  const { settings, mail, state } = await open(storage);
  const attempt = (task) => task.then((value) => ({ value }), (error) => ({ problem: error.message, permission: error.permission || "" }));
  const [names, variables] = await Promise.all([attempt(api.fetchSecretNames(settings)), attempt(api.fetchVariables(settings))]);
  const stored = new Set(names.value);
  const answer = { mail: names, schedule: variables, options: variables };
  if (names.value) {
    answer.mail = {
      ...Object.fromEntries(["sender", "receivers", "server", "port"].map((field) => [field, (stored.has(MAIL[field]) && mail[field]) || ""])),
      saved: Object.keys(MAIL).filter((field) => stored.has(MAIL[field])),
      ownServer: SERVER.some((name) => stored.has(name)),
    };
  }
  if (variables.value) {
    const schedule = parseSchedule(variables.value[SCHEDULE]);
    await storage.set({ schedule });
    // The permission may have been given meanwhile: let the hand-over try again.
    if (state.handover === "denied") await storage.set({ state: { ...state, handover: "" } });
    answer.schedule = schedule || STANDARD;
    answer.options = {
      values: Object.fromEntries(Object.entries(OPTIONS).map(([name, standard]) => [name, plain(variables.value[name], standard)])),
      // Saved as secrets by the configuration page of earlier versions.
      hidden: Object.keys(OPTIONS).filter((name) => stored.has(name) && variables.value[name] === undefined),
    };
  }
  return answer;
}

/** A switch as the monitor understands it (config.py), other values as they are. */
function plain(value, standard) {
  if (value === undefined) return standard;
  return ["true", "false"].includes(standard) ? String(/^\s*(1|true|yes|y|on)\s*$/i.test(value)) : value;
}

/** The values to write, or {problem}. An empty field keeps what is stored. */
function checkMail(input, stored, notes) {
  const text = (name) => String(input[name] || "").trim();
  const receivers = text("receivers").split(/[\s,;，；、]+/).filter(Boolean);
  const mail = { sender: text("sender"), password: text("password"), receivers: receivers.join(","), server: text("server").toLowerCase(), port: text("port") };
  if (mail.sender && !ADDRESS.test(mail.sender)) return { problem: "发件邮箱不完整，例如 name@example.com" };
  const wrong = receivers.find((one) => !ADDRESS.test(one));
  if (wrong) return { problem: `收件邮箱“${wrong}”不完整` };
  if (mail.server && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(mail.server)) return { problem: "SMTP 服务器要写成 smtp.example.com 的样子" };
  if (mail.port && !(/^\d{1,5}$/.test(mail.port) && mail.port > 0 && mail.port < 65536)) return { problem: "SMTP 端口是 1 到 65535 的数字，常见的是 465 和 587" };
  const names = { sender: "发件邮箱", password: "授权码", receivers: "收件邮箱" };
  const lacking = Object.keys(names).filter((field) => !mail[field] && !stored.has(MAIL[field]));
  if (lacking.length) return { problem: `还没有填${lacking.map((field) => names[field]).join("、")}` };
  // The password belongs to the address; with the old one no mail would leave.
  if (mail.sender && mail.sender !== notes.sender && !mail.password) return { problem: "填了新的发件邮箱，要同时填它的授权码" };
  const changed = Object.entries(mail).filter(([field, value]) => value && !(value === notes[field] && stored.has(MAIL[field])));
  return { changed };
}

export async function saveMail(storage, input, api = API) {
  const { settings, mail: notes } = await open(storage);
  const { problem, changed } = checkMail(input, new Set(await api.fetchSecretNames(settings)), notes);
  if (problem) throw new Error(problem);
  if (!changed.length) return;
  const key = await api.fetchPublicKey(settings);
  const next = { ...notes };
  for (const [index, [field, value]] of changed.entries()) {
    try {
      await api.putSecret(settings, MAIL[field], value, key);
    } catch (error) {
      if (index) error.message += "。只保存了一部分，请再保存一次";
      throw error;
    }
    if (field !== "password") {
      next[field] = value;
      await storage.set({ mail: next });
    }
  }
}

/** Back to the server that belongs to the sender's address. */
export async function resetServer(storage, api = API) {
  const { settings, mail } = await open(storage);
  for (const name of SERVER) await api.deleteSecret(settings, name);
  const { server: _server, port: _port, ...rest } = mail;
  await storage.set({ mail: rest });
}

export async function saveSchedule(storage, input, api = API) {
  const { settings } = await open(storage);
  const { problem, schedule } = checkSchedule(input);
  if (problem) throw new Error(problem);
  await api.setVariable(settings, SCHEDULE, JSON.stringify(schedule));
  await storage.set({ schedule });
}

export async function saveOptions(storage, input, api = API) {
  const { settings } = await open(storage);
  const wanted = Object.fromEntries(Object.keys(OPTIONS).map((name) => [name, String(input[name] ?? OPTIONS[name]).trim()]));
  for (const name of LISTS) wanted[name] = wanted[name].split(/[,;，；、\n]+/).map((word) => word.trim()).filter(Boolean).join(",");
  if (!/^\d{1,3}$/.test(wanted.ALERT_COOLDOWN_HOURS)) throw new Error("告警间隔要填 0 到 999 的整数");
  const [names, variables] = await Promise.all([api.fetchSecretNames(settings).catch(() => []), api.fetchVariables(settings)]);
  for (const [name, value] of Object.entries(wanted)) {
    const old = names.includes(name);
    if (value === (variables[name] ?? (old ? null : OPTIONS[name]))) continue;
    if (value) {
      // The variable wins over a secret of the same name.
      await api.setVariable(settings, name, value);
    } else {
      // "Nothing" cannot be stored; it is the absence of both.
      if (variables[name] !== undefined) await api.deleteVariable(settings, name);
      if (old) await api.deleteSecret(settings, name);
    }
  }
}

/** Starts a check ("normal") or sends a mail to try the settings ("test"). */
export async function startNow(storage, mode, api = API) {
  const { settings } = await open(storage);
  await api.startRun(settings, mode === "test" ? "test" : "normal");
}

/** Watches an ended paper again, on both sides, until its status changes. */
export async function restore(storage, key, now, api = API) {
  const { settings, state } = await load(storage);
  const { cloud, own } = state;
  if (!cloud?.[key]?.archived && !own?.[key]?.archived) throw new Error("这篇稿件没有结束，不用恢复");
  const at = new Date(now).toISOString();
  const patch = {};
  if (cloud?.[key]?.archived) {
    // A running check would save its own version of the file afterwards.
    if ((await api.fetchRuns(settings))?.some((run) => !run.conclusion)) throw new Error("云端正在检查，请过几分钟再试");
    const data = await api.changeManuscripts(settings, "chore: 恢复稿件监测 [skip ci]", (file) => {
      if (!file[key]) throw new Error("云端已经没有这篇稿件了，请先刷新");
      // The monitor writes its times without a zone, in UTC.
      return { ...file, [key]: resume(file[key], at.slice(0, 19).replace("T", " ")) };
    });
    Object.assign(patch, { cloud: data, etag: "" });
  }
  if (own?.[key]?.archived) {
    // When both had ended it, the cloud's status is the one to go on with.
    const looked = patch.cloud ? own[key].last_checked : at;
    patch.own = { ...own, [key]: { ...resume(own[key], at), archived: false, last_checked: looked } };
  }
  await storage.set({ state: advance(state, patch, now, true).next });
}
