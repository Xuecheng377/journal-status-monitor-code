// One look at one journal: opens its site in a background tab, signs in if the
// browser is not signed in yet, opens the author's list, reads it, closes the tab.
import { portalPage } from "./page.js";
import { readRows } from "./portal.js";

const SECOND = 1000;
const LIMIT = 100 * SECOND;
const CHALLENGE_LIMIT = 40 * SECOND;
const ANSWER_LIMIT = 30 * SECOND;
const SETTLE = 6 * SECOND;
const LIST_LIMIT = 25 * SECOND;
export const PORTALS = "https://*.manuscriptcentral.com/*";

/** `rejected`: the site refused the account, so trying again would only lock it. */
class VisitError extends Error {
  constructor(message, { rejected = false, unsure = false } = {}) {
    super(message);
    this.rejected = rejected;
    this.unsure = unsure;
  }
}

const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

/** Why now is a bad moment, or "". */
export async function obstacle(browser = chrome) {
  const windows = await browser.windows.getAll({ windowTypes: ["normal"] });
  if (!windows.some((window) => !window.incognito)) return "没有打开的浏览器窗口";
  // Signing in here would end the session of somebody who is filling in a form.
  if ((await browser.tabs.query({ url: PORTALS })).some((tab) => !tab.incognito)) return "你正开着投稿网站，关掉后再查";
  return "";
}

export async function visit({ url, email, password }, { browser = chrome, pause = 1000, clock = Date.now } = {}) {
  const windows = await browser.windows.getAll({ windowTypes: ["normal"] });
  const windowId = windows.find((window) => !window.incognito)?.id;
  const tab = await browser.tabs.create({ url, windowId, active: false });
  await browser.storage.session?.set({ visiting: tab.id });
  // A page on its way in has nothing to run in yet; that is no error.
  const run = async (action, args = [], world = "MAIN") => {
    try {
      const [answer] = await browser.scripting.executeScript({ target: { tabId: tab.id }, world, func: portalPage, args: [action, ...args] });
      return answer?.result ?? null;
    } catch {
      return null;
    }
  };
  try {
    await browser.tabs.update(tab.id, { muted: true, autoDiscardable: false }).catch(() => {});
    return await walk({ run, url, email, password, pause, clock, exists: () => browser.tabs.get(tab.id).then(() => true, () => false) });
  } finally {
    await browser.tabs.remove(tab.id).catch(() => {});
    await browser.storage.session?.remove("visiting");
  }
}

async function walk({ run, url, email, password, pause, clock, exists }) {
  const start = clock();
  let signedIn = 0;
  let opened = 0;
  let seen = -1;
  let waiting = 0;
  let last = null;
  while (clock() - start < LIMIT) {
    await wait(pause);
    const page = await run("look", [], "ISOLATED");
    if (!page) {
      if (!(await exists())) throw new VisitError("检查用的标签页被关掉了");
      continue;
    }
    last = page;
    if (page.blocked) {
      if (clock() - start > CHALLENGE_LIMIT) throw new VisitError("网站要求确认你是真人，请打开投稿网站通过一次验证");
      continue;
    }
    if (page.login) {
      if (!signedIn) {
        if (!page.ready) continue;
        if (await run("signIn", [email, password])) signedIn = clock();
      } else if (page.mark !== "signIn") {
        throw new VisitError("登录被拒绝：账号或密码不对，或者网站要求额外验证", { rejected: true });
      } else if (clock() - signedIn > ANSWER_LIMIT) {
        throw new VisitError("点了登录，但网站没有反应", { unsure: true });
      }
      continue;
    }
    if (page.mark === "signIn" || !page.ready) continue;
    if (!opened && page.author) {
      if (await run("openAuthor")) opened = clock();
      continue;
    }
    if (page.mark === "openAuthor" && clock() - opened < SETTLE) continue;
    // The list is filled in by scripts: believe it once it stops growing.
    const settled = page.rows.length === seen;
    seen = page.rows.length;
    if (!settled) continue;
    const manuscripts = readRows(page.rows, url);
    if (manuscripts.length || page.empty) return manuscripts;
    waiting ||= clock();
    if (clock() - waiting > LIST_LIMIT) break;
  }
  if (!last) throw new VisitError("投稿网站打不开，请检查网络");
  throw new VisitError(signedIn || opened || waiting ? "登录成功了，但没有找到稿件列表" : "网站没有显示登录框，可能打不开或改版了");
}
