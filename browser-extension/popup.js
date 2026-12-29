import { groupByJournal, newsOf, papersOf, readRecords } from "./src/model.js";
import { load } from "./src/sync.js";
import { el, groupHead, isReady, paperHead, send, showHealth } from "./src/view.js";

const $ = (id) => document.getElementById(id);
const FRESH_FOR = 60 * 1000;
// Papers that were unread when the popup opened stay marked while it is open.
const news = {};

const openPanel = async (hash = "") => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("panel.html") + hash });
  window.close();
};

function paper(record, now) {
  const hash = `#paper=${encodeURIComponent(record.key)}`;
  return el(
    "a",
    {
      class: `paper${newsOf(record, news) ? " unread" : ""}`,
      href: `panel.html${hash}`,
      onclick: (event) => {
        event.preventDefault();
        openPanel(hash);
      },
    },
    paperHead(record, { now, news: newsOf(record, news) }),
  );
}

async function render() {
  const stored = await load(chrome.storage.local);
  const { settings, state, logins } = stored;
  const now = Date.now();
  const ready = isReady(stored);
  $("refresh").hidden = !settings.token && !Object.keys(logins).length;
  await showHealth($("health"), stored, now);
  $("error").hidden = !state.error;
  $("error").textContent = state.error || "";

  if (!ready) {
    $("list").replaceChildren(
      el(
        "div",
        { class: "empty" },
        el("p", {}, "填一次投稿账号，就能在这里看到所有稿件。"),
        el("button", { class: "primary", type: "button", onclick: () => openPanel("#accounts") }, "添加投稿账号"),
        el("button", { class: "quiet", type: "button", onclick: () => send("demo", { on: true }) }, "先看示例"),
      ),
    );
    return;
  }
  Object.assign(news, state.unseen);
  const papers = state.data ? papersOf(readRecords(state.data)) : [];
  // An ended paper is listed only while its result is news.
  const shown = papers.filter((record) => !record.archived || newsOf(record, news));
  const ended = papers.length - shown.length;
  $("list").replaceChildren(
    ...groupByJournal(shown).map((group) => el("section", {}, groupHead(group), ...group.records.map((record) => paper(record, now)))),
    !shown.length && state.data ? el("p", { class: "empty" }, "没有进行中的稿件。") : "",
    !state.data && !state.error ? el("p", { class: "empty" }, "还没有稿件，第一次检查大约要一分钟。") : "",
    ended ? el("p", { class: "more" }, `另有 ${ended} 篇已结束，在“全部稿件”里查看。`) : "",
  );
  const seen = Object.fromEntries(Object.entries(state.unseen || {}).map(([key, item]) => [key, item.at]));
  if (Object.keys(seen).length) await send("seen", { seen });
}

async function refresh(type) {
  $("refresh").disabled = true;
  $("refresh").textContent = "刷新中…";
  await send(type);
  $("refresh").disabled = false;
  $("refresh").textContent = "刷新";
}

$("refresh").addEventListener("click", () => refresh("refresh"));
$("open").addEventListener("click", () => openPanel());
chrome.storage.onChanged.addListener(render);
await render();
const { settings, state } = await load(chrome.storage.local);
// Opening the popup only reads GitHub again; it never signs in anywhere.
if (settings.token && Date.now() - (state.checkedAt || 0) > FRESH_FOR) await refresh("check");
