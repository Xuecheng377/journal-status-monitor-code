import assert from "node:assert/strict";
import test from "node:test";

import { obstacle, visit } from "../src/visit.js";

const LOGIN = { url: "https://mc.manuscriptcentral.com/tie-ieee", email: "me@example.com", password: "pw" };
const ROW = { cells: ["Under Review", "26-TIE-0001", "A Study of Testable Things", "01-Oct-2026", "02-Oct-2026"], labels: [], headers: [] };
const page = (extra = {}) => ({ ready: true, mark: "", blocked: false, login: false, author: false, empty: false, rows: [], ...extra });
const FORM = page({ login: true });
const HOME = page({ author: true });
const LIST = page({ author: true, rows: [ROW] });

/** A site that shows `script[i]` until the i-th button is pressed; each look takes a second. */
function site(script, { answers = true, tabs = [], windows = [{ id: 7, incognito: false }] } = {}) {
  let time = 0;
  let place = 0;
  let mark = "";
  const log = { pressed: [], made: [], removed: [] };
  const browser = {
    windows: { getAll: async () => windows },
    storage: { session: { set: async () => {}, remove: async () => {} } },
    tabs: {
      query: async () => tabs,
      create: async (options) => (log.made.push(options), { id: 1 }),
      update: async () => {},
      get: async () => {
        if (log.closed) throw new Error("no tab");
      },
      remove: async (id) => void log.removed.push(id),
    },
    scripting: {
      executeScript: async ({ world, args: [action, ...args] }) => {
        const now = script[Math.min(place, script.length - 1)];
        if (!now) throw new Error("no page");
        if (action === "look") return assert.equal(world, "ISOLATED"), [{ result: { ...now, mark: mark || now.mark } }];
        assert.equal(world, "MAIN");
        log.pressed.push([action, ...args]);
        if (answers) place += 1;
        else mark = action;
        return [{ result: true }];
      },
    },
  };
  return { log, run: () => visit(LOGIN, { browser, pause: 0, clock: () => (time += 1000) }) };
}

test("signs in, opens the author's list and reads it in a background tab", async () => {
  const { log, run } = site([FORM, HOME, LIST]);
  assert.deepEqual((await run()).map((item) => [item.id, item.status, item.url]), [["26-TIE-0001", "Under Review", LOGIN.url]]);
  assert.deepEqual(log.pressed, [["signIn", LOGIN.email, LOGIN.password], ["openAuthor"]]);
  assert.deepEqual(log.made, [{ url: LOGIN.url, windowId: 7, active: false }]);
  assert.deepEqual(log.removed, [1]);
});

test("a browser that is signed in already sends no password", async () => {
  const { log, run } = site([HOME, LIST]);
  assert.equal((await run()).length, 1);
  assert.deepEqual(log.pressed, [["openAuthor"]]);
});

test("a refused password is tried once and reported as refused", async () => {
  const { log, run } = site([FORM, FORM]);
  await assert.rejects(run(), (error) => error.rejected && /登录被拒绝/.test(error.message));
  assert.equal(log.pressed.length, 1);
  assert.deepEqual(log.removed, [1], "the tab is closed after a failure too");
});

test("a site that does not answer is not a refused password", async () => {
  const { log, run } = site([FORM], { answers: false });
  await assert.rejects(run(), (error) => !error.rejected && error.unsure && /没有反应/.test(error.message));
  assert.equal(log.pressed.length, 1);
});

test("other troubles are named", async () => {
  await assert.rejects(site([page({ blocked: true })]).run(), /真人/);
  await assert.rejects(site([null]).run(), /打不开/);
  await assert.rejects(site([page()]).run(), /稿件列表/);
  await assert.rejects(site([FORM, HOME, page({ author: true, rows: [{ ...ROW, cells: ["a", "b"] }] })]).run(), /稿件列表/);
  const closed = site([null]);
  closed.log.closed = true;
  await assert.rejects(closed.run(), /被关掉/);
});

test("an account without papers is no failure", async () => {
  assert.deepEqual(await site([FORM, HOME, page({ author: true, empty: true })]).run(), []);
});

test("a visit waits while the user is on the site or no window is open", async () => {
  const at = (tabs, windows) => obstacle({ windows: { getAll: async () => windows }, tabs: { query: async () => tabs } });
  const open = [{ id: 1, incognito: false }];
  assert.equal(await at([], open), "");
  assert.match(await at([{ incognito: false }], open), /正开着投稿网站/);
  assert.equal(await at([{ incognito: true }], open), "");
  assert.match(await at([], [{ id: 2, incognito: true }]), /窗口/);
});
