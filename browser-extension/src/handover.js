// Tells the cloud monitor what this browser has just checked, so that it can
// skip a round that would only see the same (browser_check.py decides).
//
// The repository variable BROWSER_CHECK holds times and hashes, no manuscripts:
//   {every: hours, marks: {hash(site|email): [seconds, hash(papers)]}}
import { setVariable } from "./github.js";
import { siteOf } from "./journals.js";
import { load } from "./sync.js";

export const NAME = "BROWSER_CHECK";

export async function digest(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/**
 * The ongoing papers of one site as one text, in an order that both sides use.
 * Only what the last look really showed: a paper that is gone from the list, or
 * whose status could not be read, is a reason for the cloud to look itself.
 */
export const papersText = (own, site) =>
  Object.values(own || {})
    .filter((record) => !record.archived && !record.missing_since && !record.stale && record.url && siteOf(record.url) === site)
    .map((record) => `${record.id.toLowerCase()}|${record.status}`)
    .sort()
    .join("\n");

export async function handOver(storage, put = setVariable) {
  const { settings, state, logins } = await load(storage);
  if (!settings.token || !settings.codeRepo || !settings.hours || state.handover === "denied") return;
  const marks = {};
  for (const [site, login] of Object.entries(logins)) {
    if (!login.checkedAt || login.problem) continue;
    const key = await digest(`${site}|${login.email.toLowerCase()}`);
    marks[key] = [Math.floor(login.checkedAt / 1000), await digest(papersText(state.own, site))];
  }
  if (!Object.keys(marks).length) return;
  // Only a courtesy to the cloud: without it, both simply check.
  const refusal = await put(settings, NAME, JSON.stringify({ every: settings.hours, marks })).then(() => null, (error) => error);
  if (refusal && !refusal.permission) return;
  const { state: latest } = await load(storage);
  await storage.set({ state: { ...latest, handover: refusal ? "denied" : "on" } });
}
