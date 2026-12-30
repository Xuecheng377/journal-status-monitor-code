// Shared building blocks of the popup and the panel. Text from the portal only
// ever goes in through textContent, never as HTML.
import { STAGES, STEP_COUNT, ageText, agoText, browserHealth, dateText, healthOf, isGone, lastChange } from "./model.js";
import { patience } from "./schedule.js";

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "class") node.className = value;
    else node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.filter((child) => child !== "" && child !== false && child !== null && child !== undefined));
  return node;
}

// No answer means the background script is still the version from before an update.
export const send = async (type, payload = {}) =>
  (await chrome.runtime.sendMessage({ type, ...payload })) ?? { problem: "扩展刚更新过，请到扩展管理页点一次“重新加载”" };

/** Shows a refusal and, when the token lacks a permission, how to give it. */
export function showProblem(node, { problem, permission }, retry) {
  node.className = "result bad";
  if (!permission) return node.replaceChildren(problem);
  return node.replaceChildren(
    `${problem}。在 GitHub 上点进这个 Token，在 Repository permissions 里把 ${permission} 改成 Read and write 并保存，再回来重试。如果改好的是另一个 Token，请到“设置”里粘贴那一个。`,
    el("a", { href: "https://github.com/settings/personal-access-tokens", target: "_blank", rel: "noreferrer" }, "去 GitHub 改权限"),
    ...(retry ? [el("a", { href: "#", onclick: (event) => (event.preventDefault(), retry()) }, "重试")] : []),
  );
}

const NEWS = { new: "新稿件", again: "再次投稿", status: "有变化", earlier: "有变化" };

function stageChip(record) {
  const stage = STAGES[record.stage];
  return el("span", { class: `chip ${stage.tone}` }, stage.label);
}

function progress(record) {
  const { step, tone, label } = STAGES[record.stage];
  const bar = el("span", { class: `progress ${tone}`, role: "img", "aria-label": `进度：${label}` });
  for (let index = 1; index <= STEP_COUNT; index += 1) bar.append(el("i", { class: index <= step ? "on" : "" }));
  return bar;
}

/** Heading of one paper. `news` is what `newsOf` says about it. */
export function paperHead(record, { now, news, titleTag = "h3" }) {
  const changed = lastChange(record);
  const facts = [
    record.status === "Unknown" ? "状态没有识别出来" : record.status,
    record.earlier.length && `第 ${record.earlier.length + 1} 次投稿`,
    ageText(record, now),
    changed && `${agoText(changed, now)}有变化`,
    record.stale && "最近一次没读到新状态",
    isGone(record, now) && "已经不在投稿系统的列表里，请登录核对",
  ].filter(Boolean);
  return el(
    "div",
    { class: "paper-head" },
    el("div", { class: "row" }, stageChip(record), news && el("span", { class: "new" }, NEWS[news.type]), el("code", {}, record.id)),
    el(titleTag, {}, record.title),
    el("p", { class: "facts" }, facts.join(" · ")),
    news?.from && el("p", { class: "from" }, `上次看到：${news.from}`),
    progress(record),
  );
}

export function timeline(record) {
  if (!record.history.length) {
    return el("p", { class: "muted" }, "还没有时间线。云端下一次检查后开始记录。");
  }
  return el(
    "ol",
    { class: "timeline" },
    ...[...record.history].reverse().map((item) =>
      el(
        "li",
        { class: STAGES[item.stage].tone },
        el("time", {}, dateText(item.at, true)),
        el("span", {}, item.status),
        item.start && el("small", {}, "开始记录"),
      ),
    ),
  );
}

/** The submissions of this paper before the current one, newest first. */
export function earlierList(paper) {
  if (!paper.earlier.length) return "";
  return el(
    "div",
    { class: "earlier" },
    el("h4", {}, "以前的投稿"),
    ...paper.earlier.map((record) =>
      el(
        "div",
        { "data-round": record.key },
        el("p", {}, stageChip(record), el("code", {}, record.id), el("span", {}, record.status)),
        // One entry says no more than the line above.
        record.history.length > 1 && timeline(record),
      ),
    ),
  );
}

export function groupHead({ journal, records }) {
  return el("h2", {}, journal.name, journal.short && el("small", {}, journal.short), el("span", { class: "count" }, `${records.length} 篇`));
}

/** Is there anything to show, or does the extension still have to be set up? */
export const isReady = ({ settings, state, logins }) => Boolean(settings.token || Object.keys(logins).length || state.data);

/** Status line: are the two that check still alive? */
export async function showHealth(node, { settings, state, logins, schedule }, now) {
  const { visiting } = await chrome.storage.session.get("visiting");
  const lines = [
    browserHealth(logins, { busy: Boolean(visiting), waiting: state.waiting }, now),
    settings.token && state.checkedAt ? healthOf(state.runs, now, patience(schedule)) : null,
    state.demo ? { state: "unknown", text: "这是示例数据" } : null,
  ].filter(Boolean);
  node.hidden = !lines.length;
  node.replaceChildren(...lines.flatMap(({ state: dot, text }) => [el("span", { class: `dot ${dot}` }), el("span", {}, text)]));
}
