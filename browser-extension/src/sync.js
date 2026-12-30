// Everything that is remembered between two looks.
//
// storage.local:
//   settings  {token, stateRepo, codeRepo, minutes, hours, notify}
//   logins    {site: {...}}, see logins.js
//   schedule  when the cloud checks, as last seen; null for the standard one
//   accounts, mail   what was typed for the cloud (accounts.js, cloud.js)
//   notesOf   the monitor repository that schedule, accounts and mail belong to
//   state     {cloud, etag, own, data, snapshot, unseen, runs, checkedAt, error, waiting, handover, demo}
//
// `cloud` is the monitor's file and `own` what this browser read itself; `data`
// is the two put together and the only one that is ever shown.

import { sampleData } from "./demo.js";
import { fetchManuscripts, fetchRuns, REPO_NAME } from "./github.js";
import { diffRecords, healthOf, newsOf, papersOf, readRecords, snapshotOf } from "./model.js";
import { combine } from "./records.js";
import { patience, STANDARD } from "./schedule.js";

export const DEFAULTS = { token: "", stateRepo: "", codeRepo: "", minutes: 15, hours: 2, notify: true };
export const INTERVALS = [5, 15, 30, 60];
// How often the browser signs in by itself; 0 is only when asked.
export const HOURS = [2, 4, 8, 24, 0];

export async function load(storage) {
  const { settings, state, logins, schedule } = await storage.get(["settings", "state", "logins", "schedule"]);
  return { settings: { ...DEFAULTS, ...settings }, state: state || {}, logins: logins || {}, schedule: schedule || STANDARD };
}

/** Clean settings, or a message for the user. An empty token keeps the saved one. */
export function checkSettings(input, saved) {
  const pick = (list, value, other) => (list.includes(Number(value)) && String(value ?? "") !== "" ? Number(value) : other);
  const settings = {
    token: String(input.token || "").trim() || saved.token,
    stateRepo: String(input.stateRepo || "").trim(),
    codeRepo: String(input.codeRepo || "").trim(),
    minutes: pick(INTERVALS, input.minutes, DEFAULTS.minutes),
    hours: pick(HOURS, input.hours, DEFAULTS.hours),
    notify: Boolean(input.notify),
  };
  if (settings.token && !/^[\x21-\x7e]+$/.test(settings.token)) return { problem: "Token 里有空格或中文字符，请重新复制" };
  if ((settings.token || settings.stateRepo) && !REPO_NAME.test(settings.stateRepo)) return { problem: "数据仓库要写成 用户名/仓库名" };
  if (settings.codeRepo && !REPO_NAME.test(settings.codeRepo)) return { problem: "监控仓库要写成 用户名/仓库名" };
  if (!settings.token && settings.stateRepo) return { problem: "请填写 GitHub Token" };
  return { settings };
}

/**
 * The state after new manuscripts arrived from one side. `quiet` is for the
 * first look at a source: papers that are only new to us are no news.
 */
export function advance(state, patch, now, quiet) {
  const { demo, ...real } = state;
  const next = { ...real, ...patch };
  next.data = combine(next.cloud, next.own);
  const records = readRecords(next.data);
  const before = readRecords(state.data || {});
  const changes = diffRecords(demo ? undefined : state.snapshot, records, before).filter((change) => !(quiet && change.type === "new"));
  next.snapshot = snapshotOf(records);
  next.unseen = keepExisting(next.unseen, records);
  for (const change of changes) {
    // Two changes between two looks at the popup are one piece of news:
    // from what the user last saw to what it is now.
    const earlier = next.unseen[change.key];
    next.unseen[change.key] = { ...change, ...(earlier && { type: earlier.type, from: earlier.from }), at: now };
  }
  return { next, changes, records };
}

/**
 * One look at the repository. Returns {changes, records} with what is new.
 * `api` is replaceable for tests.
 */
export async function sync(storage, now, api = { fetchManuscripts, fetchRuns }) {
  const { settings, state } = await load(storage);
  if (!settings.token) return { changes: [], records: [] };

  let result = { next: state, changes: [], records: [] };
  const [file, runs] = await Promise.all([
    api.fetchManuscripts(settings, state.cloud ? state.etag : "").catch((error) => error),
    api.fetchRuns(settings),
  ]);
  let error = "";
  try {
    if (file instanceof Error) throw file;
    if (file) {
      readRecords(file.data);
      result = advance(state, { cloud: file.data, etag: file.etag }, now, !state.cloud);
    }
  } catch (problem) {
    // Keep the last good list on screen; only say that it may be out of date.
    error = problem.message;
  }
  await storage.set({ state: { ...result.next, runs, checkedAt: now, error } });
  return result;
}

function keepExisting(unseen = {}, records) {
  const keys = new Set(records.map((record) => record.key));
  return Object.fromEntries(Object.entries(unseen).filter(([key]) => keys.has(key)));
}

/** `seen` is {key: at}. Something newer than what was on screen stays unread. */
export async function markSeen(storage, seen) {
  const { state } = await load(storage);
  const unseen = Object.fromEntries(Object.entries(state.unseen || {}).filter(([key, item]) => seen[key] !== item.at));
  await storage.set({ state: { ...state, unseen } });
}

/** The state without what came from GitHub. */
function withoutCloud({ own, waiting }) {
  return own ? { ...advance({}, { own }, 0).next, waiting } : {};
}

export async function saveSettings(storage, input) {
  const { settings: saved, state } = await load(storage);
  const { settings, problem } = checkSettings(input, saved);
  if (problem) return { problem };
  // Another repository is another list: comparing the two would announce
  // every manuscript as new.
  const same = settings.stateRepo === saved.stateRepo;
  const kept = same ? { ...state, etag: "", handover: "" } : withoutCloud(state);
  // Another monitor has other accounts and mail addresses. Notes about the old
  // one would be shown as if they were its settings.
  const { notesOf = saved.codeRepo } = await storage.get(["notesOf"]);
  const foreign = settings.codeRepo && notesOf && notesOf !== settings.codeRepo;
  await storage.set({ settings, state: kept, notesOf: settings.codeRepo || notesOf, ...(foreign && { accounts: {}, mail: {}, schedule: null }) });
  return {};
}

/** Forget GitHub, keep what this browser does itself. */
export async function disconnect(storage) {
  const { settings, state } = await load(storage);
  await storage.set({ settings: { ...settings, token: "", stateRepo: "", codeRepo: "" }, state: withoutCloud(state) });
}

/** Made-up manuscripts to look around with. They leave with the first real ones, and never replace any. */
export async function showDemo(storage, on, now) {
  const { state } = await load(storage);
  if (state.data && !state.demo) return;
  const data = on ? sampleData(now) : undefined;
  await storage.set({ state: on ? { demo: true, data, snapshot: snapshotOf(readRecords(data)) } : {} });
}

export function badgeOf({ settings, state, logins = {}, schedule = STANDARD }, now = Date.now()) {
  const papers = state.data ? papersOf(readRecords(state.data)) : [];
  const count = papers.filter((paper) => newsOf(paper, state.unseen || {})).length;
  if (count) return { text: String(count), color: "#2563eb" };
  // Nobody opens the popup to see that nothing was checked, so the badge says it.
  const silent = settings.token && state.runs?.length && healthOf(state.runs, now, patience(schedule)).state === "bad";
  const wrong = (settings.token && state.error) || silent || Object.values(logins).some((login) => login.rejected);
  return wrong ? { text: "!", color: "#b42318" } : { text: "", color: "#2563eb" };
}
