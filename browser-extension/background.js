import { readSettings, resetServer, restore, saveMail, saveOptions, saveSchedule, startNow } from "./src/cloud.js";
import { handOver } from "./src/handover.js";
import { dueSites, readAll, record, removeAll, saveAll } from "./src/logins.js";
import { newsOf, noticeOf, papersOf } from "./src/model.js";
import { badgeOf, disconnect, load, markSeen, saveSettings, showDemo, sync } from "./src/sync.js";
import { forget, unlock } from "./src/vault.js";
import { obstacle, visit } from "./src/visit.js";

const store = chrome.storage.local;
// The passwords and the token are none of the business of a web page's process.
// Older browsers cannot restrict this storage; there it stays as it was.
store.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => {});
const READ = "sync";
const VISIT = "visit";
const NOTICES_AT_ONCE = 3;

// Storage has no transactions: run everything that writes one after another.
let queue = Promise.resolve();
function inOrder(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

async function showBadge() {
  const { text, color } = badgeOf(await load(store));
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

function notify(id, { title, message }) {
  return chrome.notifications.create(id, { type: "basic", iconUrl: "icons/128.png", title, message });
}

async function announce({ changes, records }) {
  await showBadge();
  const { settings } = await load(store);
  if (!settings.notify || !changes.length) return;
  const items = Object.fromEntries(changes.map((change) => [change.key, change]));
  const news = papersOf(records).map((paper) => newsOf(paper, items)).filter(Boolean);
  if (news.length > NOTICES_AT_ONCE) {
    await notify("many", { title: `${news.length} 篇稿件有变化`, message: "点开查看详情" });
    return;
  }
  for (const item of news) await notify(`paper:${item.record.key}`, noticeOf(item));
}

/** Reads what the cloud monitor saved. */
const readCloud = async () => announce(await sync(store, Date.now()));

// Signing in takes a while, so it runs beside the queue; only its results go
// through it. One round at a time.
let round = null;
function visitSites(asked) {
  // An account that was just added must not have to wait for the next alarm.
  const mine = round ? (asked ? round.catch(() => {}).then(() => visitDue(asked)) : round) : visitDue(asked);
  round = mine;
  return mine.finally(() => {
    if (round === mine) round = null;
  });
}

async function visitDue(asked) {
  const { settings, logins } = await load(store);
  const sites = dueSites(logins, settings.hours, Date.now(), asked);
  if (!sites.length) return;
  const reason = await obstacle();
  await inOrder(async () => {
    const { state } = await load(store);
    if ((state.waiting || "") !== reason) await store.set({ state: { ...state, waiting: reason } });
  });
  if (reason) return;
  for (const site of sites) {
    let result;
    try {
      const login = (await load(store)).logins[site];
      if (!login) continue;
      result = { manuscripts: await visit({ url: login.url, email: login.email, password: await unlock(login.secret) }) };
    } catch (error) {
      result = { error };
    }
    await inOrder(async () => announce(await record(store, site, result, Date.now())));
  }
  await inOrder(() => handOver(store));
}

/** A tab that was left open because the browser stopped this script half way. */
async function closeLeftTab() {
  const { visiting } = await chrome.storage.session.get("visiting");
  if (!visiting) return;
  await chrome.tabs.remove(visiting).catch(() => {});
  await chrome.storage.session.remove("visiting");
}

async function schedule() {
  const { settings } = await load(store);
  for (const [name, minutes] of [[READ, settings.minutes], [VISIT, 10]]) {
    const alarm = await chrome.alarms.get(name);
    if (alarm?.periodInMinutes !== minutes) await chrome.alarms.create(name, { delayInMinutes: 1, periodInMinutes: minutes });
  }
}

const actions = {
  check: readCloud,
  save: async ({ input }) => {
    const before = (await load(store)).settings.token;
    const result = await saveSettings(store, input);
    if (result.problem) return result;
    await schedule();
    await readCloud();
    const { settings, state } = await load(store);
    const token = settings.token !== before ? "new" : input.token ? "same" : "kept";
    if (state.error || !settings.token || !settings.codeRepo) return { problem: state.error, token };
    // Reading the list takes fewer permissions than the other pages need.
    const { mail, schedule: times } = await readSettings(store);
    const refused = [mail, times].filter((part) => part.permission);
    return { token, ...(refused.length && { lacking: { problem: refused[0].problem, permission: refused.map((part) => part.permission).join(" 和 ") } }) };
  },
  seen: async ({ seen }) => {
    await markSeen(store, seen);
    await showBadge();
  },
  accounts: () => readAll(store),
  saveAccount: async ({ input }) => {
    const answer = await saveAll(store, input);
    await showBadge();
    if (input.here) visitSites(true).catch(() => {});
    return answer;
  },
  removeAccount: async ({ site, slot }) => {
    const answer = await removeAll(store, { site, slot });
    await showBadge();
    return answer;
  },
  cloud: () => readSettings(store),
  saveMail: async ({ input }) => (await saveMail(store, input), readSettings(store)),
  resetServer: async () => (await resetServer(store), readSettings(store)),
  saveSchedule: async ({ input }) => (await saveSchedule(store, input), readSettings(store)),
  saveOptions: async ({ input }) => (await saveOptions(store, input), readSettings(store)),
  run: ({ mode }) => startNow(store, mode),
  restore: async ({ key }) => {
    await restore(store, key, Date.now());
    await showBadge();
  },
  demo: async ({ on }) => {
    await showDemo(store, on, Date.now());
    await showBadge();
  },
  disconnect: async () => {
    await disconnect(store);
    await showBadge();
  },
  clear: async () => {
    await store.clear();
    await forget().catch(() => {});
    await showBadge();
  },
};
// These wait for a round of visits, which must not hold up the queue.
const besides = {
  refresh: async () => {
    await Promise.all([inOrder(readCloud), visitSites(true)]);
  },
};

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only the popup and the panel give orders, never a tab on a web site.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  const type = message?.type;
  let answer;
  if (Object.hasOwn(actions, type)) answer = inOrder(() => actions[type](message));
  else if (Object.hasOwn(besides, type)) answer = besides[type](message);
  else return false;
  answer.then(
    (result) => reply(result || {}),
    (error) => reply({ problem: error.message, permission: error.permission || "" }),
  );
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === READ) inOrder(readCloud).catch(() => {});
  if (alarm.name === VISIT) visitSites(false).catch(() => {});
});

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  const key = id.startsWith("paper:") ? id.slice("paper:".length) : "";
  chrome.tabs.create({ url: chrome.runtime.getURL("panel.html") + (key && `#paper=${encodeURIComponent(key)}`) });
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") chrome.runtime.openOptionsPage();
});

// Runs whenever the worker wakes up, which includes browser start.
inOrder(async () => {
  await closeLeftTab();
  await schedule();
  await showBadge();
});
