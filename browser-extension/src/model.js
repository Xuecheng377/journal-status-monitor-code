// Pure functions: the stored JSON in, things to show out. No browser APIs here,
// so everything can be tested with plain Node.
import { journalByCode } from "./journals.js";

// The stage comes with the record (stages.py, status.js); this is only how to show it.
// `step` is the position on the five-part progress bar; only an outcome fills it.
export const STAGES = {
  draft: { label: "未提交", tone: "quiet", step: 0 },
  submitted: { label: "已投稿", tone: "quiet", step: 1 },
  editor: { label: "编辑处理", tone: "info", step: 2 },
  review: { label: "审稿中", tone: "info", step: 3 },
  decision: { label: "待决定", tone: "busy", step: 4 },
  revision: { label: "需修改", tone: "warn", step: 4 },
  accepted: { label: "已录用", tone: "good", step: 5 },
  rejected: { label: "已拒稿", tone: "bad", step: 5 },
  withdrawn: { label: "已撤稿", tone: "quiet", step: 5 },
  transferred: { label: "已转投", tone: "quiet", step: 5 },
  other: { label: "其他", tone: "quiet", step: 0 },
};
export const STEP_COUNT = 5;

const DAY = 24 * 60 * 60 * 1000;
const UNTITLED = "未命名稿件";
// "Untitled" is what the monitor writes; two such records have nothing in common.
const NO_TITLE = new Set([UNTITLED, "untitled"]);

/** Milliseconds, or null. A time without an offset was written by the runner, whose clock is UTC. */
export function parseTime(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  const iso = text.replace(" ", "T");
  const time = Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(iso) || iso.length === 10 ? iso : `${iso}Z`);
  return Number.isNaN(time) ? null : time;
}

export function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export function journalOf(url, source) {
  const href = safeUrl(url);
  if (href) {
    const { hostname, pathname } = new URL(href);
    const site = pathname.split("/").filter(Boolean)[0] || "";
    const known = journalByCode(site);
    if (known) return known;
    if (site && /(^|\.)(manuscriptcentral|editorialmanager)\.com$/.test(hostname)) {
      return { name: site.toUpperCase(), short: "" };
    }
  }
  return { name: source || "未知来源", short: "" };
}

/** Records from data/manuscripts.json. Throws when the file is not what the monitor writes. */
export function readRecords(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("稿件数据格式不对");
  return Object.entries(data)
    .filter(([, record]) => record && typeof record === "object")
    .map(([key, record]) => {
      const status = String(record.status || "Unknown");
      const history = (Array.isArray(record.history) ? record.history : [])
        .map((item) => ({
          at: parseTime(item?.at),
          status: String(item?.status || ""),
          stage: Object.hasOwn(STAGES, item?.stage) ? item.stage : "other",
          start: Boolean(item?.start),
        }))
        .filter((item) => item.at && item.status);
      return {
        key,
        id: String(record.id || ""),
        title: String(record.title || UNTITLED),
        status,
        stage: Object.hasOwn(STAGES, record.stage) ? record.stage : "other",
        journal: journalOf(record.url, record.source),
        url: safeUrl(record.url),
        archived: Boolean(record.archived),
        stale: Boolean(record.stale),
        missingSince: parseTime(record.missing_since),
        firstSeen: parseTime(record.first_seen),
        submittedAt: parseTime(record.submitted_at),
        history,
      };
    });
}

// Letters and digits only, so that case, spacing, hyphens and punctuation do not matter.
const titleKey = (title) => title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// TFS-2026-0001 and 26-TIE-0001 both hold a year and then a running number.
function numberOrder(id) {
  const numbers = (id.match(/\d+/g) || []).map(Number);
  const [year = 0] = numbers;
  return (year < 100 ? year + 2000 : year) * 1e6 + (numbers.length > 1 ? numbers.at(-1) : 0);
}

/**
 * Papers instead of submissions. A paper that is submitted again gets a new
 * number but keeps its title, so submissions with one title in one journal are
 * one paper: the latest record, with the ones before it in `earlier`.
 */
export function papersOf(records) {
  const groups = new Map();
  for (const record of records) {
    const title = titleKey(record.title);
    const group = title && !NO_TITLE.has(title) ? `${record.journal.name}\n${title}` : record.key;
    groups.set(group, [...(groups.get(group) || []), record]);
  }
  return [...groups.values()].map((group) => {
    const dated = group.every((record) => record.submittedAt);
    const order = (record) => (dated ? record.submittedAt : numberOrder(record.id));
    const [latest, ...earlier] = [...group].sort(
      (a, b) => a.archived - b.archived || order(b) - order(a) || numberOrder(b.id) - numberOrder(a.id),
    );
    return { ...latest, earlier };
  });
}

/**
 * What is new about a paper, given {key: {type, from, to}} per submission; null
 * if nothing is. `again` is a new submission of a paper that was already known.
 */
export function newsOf(paper, items) {
  const item = items[paper.key];
  if (item?.type === "new" && paper.earlier.some((record) => items[record.key]?.type !== "new")) {
    return { ...item, type: "again", record: paper };
  }
  if (item) return { ...item, record: paper };
  const record = paper.earlier.find((one) => items[one.key]);
  return record ? { type: "earlier", to: items[record.key].to, record } : null;
}

/** When the status last changed, or null if it has not changed since tracking began. */
export function lastChange(record) {
  const last = record.history.at(-1);
  return last && !last.start ? last.at : null;
}

export function snapshotOf(records) {
  return Object.fromEntries(records.map((record) => [record.key, record.status]));
}

/**
 * What changed since the snapshot. Without one this is the first read: nothing is
 * news. `before` are the records of the snapshot: a paper that gets its number
 * gets another key, and is no new paper.
 */
export function diffRecords(snapshot, records, before = []) {
  if (!snapshot) return [];
  const keys = new Set(records.map((record) => record.key));
  const gone = before.filter((record) => !keys.has(record.key));
  const changes = [];
  for (const record of records) {
    const title = titleKey(record.title);
    const old = gone.find((one) => title && titleKey(one.title) === title && one.journal.name === record.journal.name);
    const from = Object.hasOwn(snapshot, record.key) ? snapshot[record.key] : old?.status;
    if (from === undefined) changes.push({ key: record.key, type: "new", to: record.status });
    else if (from !== record.status) changes.push({ key: record.key, type: "status", from, to: record.status });
  }
  return changes;
}

export const FILTERS = {
  active: { label: "进行中", test: (record) => !record.archived },
  revision: { label: "需修改", test: (record) => !record.archived && record.stage === "revision" },
  ended: { label: "已结束", test: (record) => record.archived },
  all: { label: "全部", test: () => true },
};

export function countByFilter(records) {
  return Object.fromEntries(Object.entries(FILTERS).map(([id, filter]) => [id, records.filter(filter.test).length]));
}

export function filterRecords(records, filter = "active", query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return records.filter((record) => {
    if (!FILTERS[filter].test(record)) return false;
    const numbers = (record.earlier || []).map((one) => one.id);
    const text = [record.title, record.id, ...numbers, record.status, STAGES[record.stage].label, record.journal.name, record.journal.short]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** [{journal, records}], ongoing and recently changed first. */
export function groupByJournal(records) {
  const recent = (record) => lastChange(record) || record.submittedAt || record.firstSeen || 0;
  const sorted = [...records].sort((a, b) => a.archived - b.archived || recent(b) - recent(a));
  const groups = new Map();
  for (const record of sorted) {
    if (!groups.has(record.journal.name)) groups.set(record.journal.name, { journal: record.journal, records: [] });
    groups.get(record.journal.name).records.push(record);
  }
  return [...groups.values()];
}

/** "已投 87 天", or "已跟踪 12 天" when the portal did not show a submission date. */
export function ageText(record, now) {
  if (record.archived) return "";
  const since = record.submittedAt ?? record.firstSeen;
  if (!since || since > now) return "";
  return `${record.submittedAt ? "已投" : "已跟踪"} ${Math.floor((now - since) / DAY)} 天`;
}

/** One look at a list that was still loading is no reason to say so. */
export const isGone = (record, now) => !record.archived && Boolean(record.missingSince) && now - record.missingSince >= DAY;

export function agoText(time, now) {
  if (!time) return "";
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 60 / 24)} 天前`;
}

/** A number in the middle of Chinese text has a space before it. */
const spaced = (text) => (/^\d/.test(text) ? ` ${text}` : text);

export function dateText(time, withClock = false) {
  if (!time) return "";
  const date = new Date(time);
  const pad = (value) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withClock ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

/** Is the cloud monitor itself alive? `runs` is GitHub's list, newest first; `patience` how long it may be silent. */
export function healthOf(runs, now, patience = 12 * 60 * 60 * 1000) {
  if (!runs) return { state: "unknown", text: "看不到云端运行记录" };
  // A test run only sends a mail and checks nothing.
  const checks = runs.filter((run) => !/\(test\b/.test(run.title));
  if (!checks.length) return { state: "bad", text: "云端还没有检查记录" };
  // GitHub cancels a queued run when a newer one takes its place; that is no failure.
  const done = checks.find((run) => run.conclusion && run.conclusion !== "cancelled");
  const passed = checks.find((run) => run.conclusion === "success");
  if (done && done.conclusion !== "success") {
    return { state: "bad", text: `云端最近一次检查失败（${agoText(done.at, now)}）` };
  }
  if (passed && now - passed.at > patience) {
    return { state: "bad", text: `云端已经 ${agoText(passed.at, now).replace("前", "")}没有成功检查` };
  }
  if (!checks[0].conclusion) return { state: "busy", text: "云端正在检查" };
  if (!passed) return { state: "bad", text: "云端还没有成功检查过" };
  return { state: "good", text: `云端${spaced(agoText(passed.at, now))}检查过` };
}

/** Is this browser's own checking alive? `logins` as stored, or null when there are none. */
export function browserHealth(logins, { busy, waiting } = {}, now) {
  const list = Object.values(logins || {});
  if (!list.length) return null;
  if (busy) return { state: "busy", text: "浏览器正在检查" };
  const broken = list.filter((login) => login.problem);
  if (broken.length) return { state: "bad", text: `浏览器有 ${broken.length} 个账号没查成` };
  const oldest = Math.min(...list.map((login) => login.checkedAt || 0));
  if (waiting) return { state: "unknown", text: `浏览器暂时没查：${waiting}` };
  if (!oldest) return { state: "unknown", text: "浏览器还没有检查过" };
  return { state: "good", text: `浏览器${spaced(agoText(oldest, now))}检查过` };
}

/** Text of a desktop notification for `newsOf`. */
export function noticeOf({ type, from, to, record }) {
  const name = record.id || record.title;
  const stage = STAGES[record.stage].label;
  const kind = { new: "新稿件", again: "再次投稿" }[type];
  return kind
    ? { title: `${kind}：${name}`, message: `${stage} · ${to}\n${record.title}` }
    : { title: `${stage}：${name}`, message: `${from ? `${from} → ` : ""}${to}\n${record.title}` };
}

export function toMarkdown(records, now) {
  const inline = (value) => String(value).replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1").trim();
  const lines = ["# 投稿记录", "", `导出时间：${dateText(now, true)}`, ""];
  for (const { journal, records: papers } of groupByJournal(records)) {
    lines.push(`## ${inline(journal.name)}`, "");
    for (const record of papers) {
      lines.push(`### ${inline(record.title)}`, "");
      lines.push(`- 稿件号：${inline(record.id) || "无"}`);
      lines.push(`- 当前状态：${STAGES[record.stage].label}（${inline(record.status)}）`);
      if (record.submittedAt) lines.push(`- 投稿日期：${dateText(record.submittedAt)}`);
      if (record.firstSeen) lines.push(`- 开始跟踪：${dateText(record.firstSeen)}`);
      if (record.url) lines.push(`- 投稿系统：<${record.url}>`);
      if (record.history.length) {
        lines.push("- 时间线：");
        for (const item of record.history) {
          lines.push(`  - ${dateText(item.at)} ${inline(item.status)}${item.start ? "（开始记录）" : ""}`);
        }
      }
      if (record.earlier?.length) {
        lines.push("- 以前的投稿：");
        for (const one of record.earlier) lines.push(`  - ${inline(one.id) || "无稿件号"}：${STAGES[one.stage].label}（${inline(one.status)}）`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}
