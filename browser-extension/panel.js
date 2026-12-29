import { openAccounts, updateAccounts } from "./panel-accounts.js";
import { openCloud, updateCloud } from "./panel-cloud.js";
import { FILTERS, countByFilter, dateText, filterRecords, groupByJournal, newsOf, papersOf, readRecords, toMarkdown } from "./src/model.js";
import { HOURS, INTERVALS, load } from "./src/sync.js";
import { earlierList, el, groupHead, isReady, paperHead, send, showHealth, showProblem, timeline } from "./src/view.js";

const $ = (id) => document.getElementById(id);
const form = $("form");
const news = {};
const expanded = new Set();
let filter = "active";
let records = [];
let focusKey = "";
let demo = false;

function facts(record) {
  const rows = [
    ["稿件号", record.id],
    ["原始状态", record.status],
    ["投稿日期", dateText(record.submittedAt)],
    ["开始跟踪", dateText(record.firstSeen)],
  ];
  return el("dl", {}, ...rows.filter(([, value]) => value).map(([name, value]) => el("div", {}, el("dt", {}, name), el("dd", {}, value))));
}

function copyButton(record) {
  const button = el("button", { class: "quiet", type: "button" }, "复制稿件号");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(record.id);
      button.textContent = "已复制";
    } catch {
      button.textContent = "复制失败";
    }
    setTimeout(() => (button.textContent = "复制稿件号"), 1500);
  });
  return button;
}

/** For a paper that has ended: the monitor stops looking at those. */
function restoreButton(record, note) {
  const button = el("button", { type: "button" }, "恢复跟踪");
  button.addEventListener("click", async () => {
    button.disabled = true;
    note.className = "result";
    note.textContent = "正在恢复…";
    const answer = await send("restore", { key: record.key });
    button.disabled = false;
    // On success the list is drawn anew, with the paper among the ongoing ones.
    if (answer.problem) showProblem(note, answer);
  });
  return button;
}

function paper(record, now) {
  const note = el("p", { class: "result", role: "status" });
  const node = el(
    "details",
    { class: `paper${newsOf(record, news) ? " unread" : ""}`, open: expanded.has(record.key), "data-key": record.key },
    el("summary", {}, paperHead(record, { now, news: newsOf(record, news) })),
    el(
      "div",
      { class: "detail" },
      facts(record),
      timeline(record),
      el(
        "div",
        { class: "actions" },
        record.url && el("a", { class: "button", href: record.url, target: "_blank", rel: "noreferrer" }, "打开投稿系统"),
        record.id && copyButton(record),
        record.archived && !demo && restoreButton(record, note),
      ),
      note,
      earlierList(record),
    ),
  );
  node.addEventListener("toggle", () => (node.open ? expanded.add(record.key) : expanded.delete(record.key)));
  return node;
}

function renderList() {
  const now = Date.now();
  const counts = countByFilter(records);
  $("filters").replaceChildren(
    ...Object.entries(FILTERS).map(([id, { label }]) =>
      el(
        "button",
        {
          type: "button",
          "aria-pressed": String(id === filter),
          onclick: () => {
            filter = id;
            renderList();
            $("filters").querySelector('[aria-pressed="true"]').focus();
          },
        },
        el("b", {}, String(counts[id])),
        label,
      ),
    ),
  );
  const shown = filterRecords(records, filter, $("query").value);
  $("export").disabled = !shown.length;
  $("list").replaceChildren(
    ...groupByJournal(shown).map((group) => el("section", {}, groupHead(group), ...group.records.map((record) => paper(record, now)))),
    shown.length ? "" : el("p", { class: "empty" }, records.length ? "没有符合条件的稿件。" : "还没有稿件，第一次检查大约要一分钟。"),
  );
  if (focusKey) {
    const target = [...document.querySelectorAll("[data-key]")].find((node) => node.dataset.key === focusKey);
    focusKey = "";
    target?.scrollIntoView({ block: "center" });
    target?.querySelector("summary").focus();
  }
}

async function render() {
  const stored = await load(chrome.storage.local);
  const { settings, state, logins } = stored;
  await showHealth($("health"), stored, Date.now());
  $("refresh").hidden = !settings.token && !Object.keys(logins).length;
  $("demo").hidden = !state.demo;
  $("handover").textContent = settings.token ? HANDOVER[state.handover] || "" : "";
  updateAccounts(logins);
  $("tab-cloud").hidden = !hasCloud(settings);
  updateCloud(stored);
  demo = Boolean(state.demo);
  $("error").hidden = !state.error;
  $("error").textContent = state.error ? `${state.error}。下面是上次读到的内容。` : "";
  records = state.data ? papersOf(readRecords(state.data)) : [];
  // A link may name an earlier submission; the paper is listed under its latest.
  const linked = records.find((record) => record.earlier.some((one) => one.key === focusKey));
  if (linked) {
    focusKey = linked.key;
    expanded.add(focusKey);
  }
  Object.assign(news, state.unseen);
  renderList();
  const seen = Object.fromEntries(Object.entries(state.unseen || {}).map(([key, item]) => [key, item.at]));
  // News that arrives while the panel is in a background tab has not been seen.
  const looking = !$("papers").hidden && document.visibilityState === "visible";
  if (looking && Object.keys(seen).length) await send("seen", { seen });
}

const hasCloud = ({ token, codeRepo }) => Boolean(token && codeRepo);

const HANDOVER = {
  on: "浏览器刚查过、结果又和云端一样时，云端会跳过那一次。",
  denied: "Token 没有 Variables 写入权限，所以浏览器查过以后，云端仍会照常再查一次。不影响结果。",
};

const TOKEN = { new: "已换成刚填的 Token", same: "填的 Token 和原来的一样", kept: "仍用原来的 Token" };

async function fillForm() {
  const { settings } = await load(chrome.storage.local);
  form.minutes.replaceChildren(...INTERVALS.map((value) => el("option", { value }, `${value} 分钟`)));
  form.hours.replaceChildren(...HOURS.map((value) => el("option", { value }, value ? `${value} 小时` : "不自动检查")));
  form.token.placeholder = settings.token ? "已保存，留空表示不修改" : "github_pat_…";
  for (const name of ["stateRepo", "codeRepo", "minutes", "hours"]) form[name].value = settings[name];
  $("github").open ||= Boolean(settings.token);
  $("disconnect").hidden = !settings.token;
  form.notify.checked = settings.notify;
}

async function route() {
  const stored = await load(chrome.storage.local);
  const ready = isReady(stored);
  // With the old address left standing, a click on that tab would do nothing later.
  if (location.hash === "#cloud" && !hasCloud(stored.settings)) history.replaceState(null, "", "#settings");
  const hash = location.hash;
  const named = ["settings", "accounts", "cloud"].find((id) => hash === `#${id}`);
  const view = named || (ready || hash.startsWith("#paper") ? "papers" : "accounts");
  for (const id of ["papers", "accounts", "cloud", "settings"]) {
    $(id).hidden = id !== view;
    if (id === view) $(`tab-${id}`).setAttribute("aria-current", "page");
    else $(`tab-${id}`).removeAttribute("aria-current");
  }
  if (hash.startsWith("#paper=")) {
    focusKey = decodeURIComponent(hash.slice("#paper=".length));
    expanded.add(focusKey);
    filter = "all";
    $("query").value = "";
  }
  if (view === "settings") await fillForm();
  if (view === "accounts") openAccounts();
  if (view === "cloud") openCloud();
  await render();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("[type=submit]");
  button.disabled = true;
  $("result").className = "result";
  $("result").textContent = "正在保存…";
  const { problem, token, lacking } = await send("save", {
    input: {
      token: form.token.value,
      stateRepo: form.stateRepo.value,
      codeRepo: form.codeRepo.value,
      minutes: form.minutes.value,
      hours: form.hours.value,
      notify: form.notify.checked,
    },
  });
  button.disabled = false;
  if (problem) {
    $("result").className = "result bad";
    $("result").textContent = problem;
    return;
  }
  form.token.value = "";
  await fillForm();
  const { settings } = await load(chrome.storage.local);
  if (lacking) return showProblem($("result"), { ...lacking, problem: `已保存，${TOKEN[token]}。能读稿件列表，但${lacking.problem}` });
  $("result").className = "result good";
  $("result").textContent = settings.token ? `已保存。GitHub 连接正常，现在共有 ${records.length} 篇稿件，${TOKEN[token]}。` : "已保存。";
});

$("clear").addEventListener("click", async () => {
  if (!confirm("清除这台电脑上保存的账号、密码、设置和稿件记录？GitHub 上的数据不受影响。")) return;
  await send("clear");
  for (const key of Object.keys(news)) delete news[key];
  await fillForm();
  $("result").className = "result";
  $("result").textContent = "已清除。";
});

$("refresh").addEventListener("click", async () => {
  $("refresh").disabled = true;
  $("refresh").textContent = "刷新中…";
  await send("refresh");
  $("refresh").disabled = false;
  $("refresh").textContent = "刷新";
});

$("disconnect").addEventListener("click", async () => {
  if (!confirm("断开 GitHub？这台电脑不再读取云端结果。云端检查和发邮件照常进行。")) return;
  await send("disconnect");
  await fillForm();
  $("result").className = "result";
  $("result").textContent = "已断开。";
});
$("demo-off").addEventListener("click", async () => {
  await send("demo", { on: false });
  location.hash = "#accounts";
});

$("query").addEventListener("input", renderList);
$("export").addEventListener("click", () => {
  const now = Date.now();
  const text = toMarkdown(filterRecords(records, filter, $("query").value), now);
  const link = el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/markdown" })), download: `投稿记录-${dateText(now)}.md` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

addEventListener("hashchange", route);
chrome.storage.onChanged.addListener(render);
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && render());
await route();
