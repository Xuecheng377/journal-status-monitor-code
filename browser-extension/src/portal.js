// Reads manuscripts out of the author's list on ScholarOne. The rules are those
// of monitor.py: a row that both read must come out the same, or one paper would
// seem to change back and forth between the two.
import { isUnknownStatus, normalizeStatus, words } from "./status.js";

const STATUS_PHRASES = words(
  "^(?:revise(?:\\s*(?:and|&|/)\\s*resubmit)?" +
    "|(?:in|under|sent to|ready for|forwarded to) production" +
    "|production(?: completed?)?" +
    "|(?:article )?in press" +
    "|(?:in )?copy-?editing" +
    "|(?:sent|forwarded) to (?:the )?publisher" +
    "|(?:under|in) (?:consideration|evaluation|assessment)" +
    "|(?:submission )?transferred" +
    "|transfer (?:pending|offered|completed?)" +
    "|(?:in )?(?:technical|quality|initial) (?:check|screening)" +
    "|(?:returned|sent back) to (?:the )?authors?" +
    "|completed?|pending|draft)$",
);
const STATUS_WORDS = [
  "submitted", "review", "decision", "revision", "editor", "awaiting", "processing", "accept", "reject", "incomplete",
  "withdrawn", "published", "with editor", "with reviewer", "with associate editor", "with editor-in-chief",
];
// Lines of a status cell that are never the status itself.
const NOT_A_STATUS = ["contact journal", "eic:", "adm:", "view submission", "submitting author", "manuscript files", "action"];

// Menu, search and footer rows.
const MENU_ACTIONS = words("\\blog ?out\\b|\\bcreate new submission\\b");
const MENU_LABELS = words(
  "^(?:(?:get )?help(?: now| center)?|search(?: (?:manuscripts?|submissions?))?" +
    "|(?:author )?instructions(?: (?:&|and) forms)?|privacy(?: (?:policy|notice|statement))?" +
    "|terms(?: (?:and|&) conditions)?(?: of (?:use|service))?)$",
);
const MENU_WORDS = words("\\b(?:help|instructions|privacy|terms|search)\\b");
const NUMBER = words("\\b(?:[a-z0-9]+(?:[-_][a-z0-9]+)*[-_]\\d{2,}[a-z0-9]*|[a-z]{1,8}\\d{4,}|\\d{5,})\\b", "gi");

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
const DATE_TOKENS = [
  `^(?:${MONTH})[-_ ]?\\d{2,4}$`,
  `^\\d{1,2}[-_ ](?:${MONTH})[-_ ]\\d{2,4}$`,
  "^\\d{4}[-_/]\\d{1,2}[-_/]\\d{1,2}$",
].map((source) => new RegExp(source));

const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
const linesOf = (cell) => String(cell || "").split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/).map(clean).filter(Boolean);
const longest = (cells) => cells.reduce((best, cell) => (cell.length > best.length ? cell : best));

const isDateToken = (value) => DATE_TOKENS.some((pattern) => pattern.test(value.trim().toLowerCase()));

function statusScore(value) {
  const text = value.toLowerCase();
  const score = STATUS_WORDS.filter((word) => text.includes(word)).length;
  return score || (STATUS_PHRASES.test(normalizeStatus(text)) ? 1 : 0);
}

const hasNumber = (text) => [...text.matchAll(NUMBER)].some(([match]) => !isDateToken(match));

function isMenuRow(cells) {
  const lines = cells.flatMap(linesOf).map((line) => line.toLowerCase());
  if (lines.some((line) => MENU_ACTIONS.test(line) || MENU_LABELS.test(line))) return true;
  // A menu word inside a longer text is a paper title when the row has a number
  // in a cell of its own; a cell with both is layout wrapped around the list.
  const cleaned = cells.map(clean);
  const worded = cleaned.filter((cell) => MENU_WORDS.test(cell.toLowerCase()));
  if (!worded.length) return false;
  const others = cleaned.filter((cell) => !MENU_WORDS.test(cell.toLowerCase()));
  return !others.some(hasNumber) || worded.some(hasNumber);
}

// ------------------------------------------------------------ number and title
const NO_ID = (text) => !text || isDateToken(text) || /^(?:19|20)\d{2}$/.test(text) || Boolean(statusScore(text));
const STRONG_ID = words("\\b\\d{2}-[A-Z]{1,8}-\\d{2,}[-_A-Z0-9]*\\b", "i");
const WEAK_IDS = [words("\\b[A-Z]{1,8}[-_ ]?\\d{2,}[-_A-Z0-9]*\\b", "i"), words("\\b\\d{5,}[-_A-Z0-9]*\\b", "i")];

function pickId(cells) {
  for (const cell of cells) {
    const compact = cell.replace(/\s*\(REX-PROD[^)]*\)/gi, "").trim();
    for (const pattern of compact.length > 60 ? [STRONG_ID] : [STRONG_ID, ...WEAK_IDS]) {
      const match = compact.match(pattern)?.[0];
      if (match && !NO_ID(match)) return match;
    }
  }
  const fallback = (cells[0] || "").trim();
  return fallback && fallback.length <= 60 && !NO_ID(fallback) ? fallback : "";
}

const ACTIONS = ["View Submission", "Submitting Author", "Submitted Manuscripts?", "Manuscript Files"].map((label) =>
  words(`\\b${label}\\b.*$`, "i"),
);
const normalizeTitle = (value) =>
  ACTIONS.reduce((text, action) => text.replace(action, "").trim(), clean(value)).replace(/^[ \-|]+|[ \-|]+$/g, "");

function withoutStatus(value) {
  let text = normalizeTitle(value);
  for (;;) {
    const match = text.match(/\s+(\((?:[^()]|\([^()]*\))*\))\s*$/);
    if (!match || !statusScore(match[1])) return text;
    text = text.slice(0, match.index).trim();
  }
}
const displayTitle = (value) => withoutStatus(value) || normalizeTitle(value) || "Untitled manuscript";
export const identityTitle = (value) =>
  withoutStatus(value).replace(/\s+/g, " ").trim().toLowerCase().replace(/[^\p{L}\p{N}_\s:;-]/gu, "").replace(/\s+/g, " ").trim();

const REX = words("\\bREX-PROD\\b", "i");
const UUID = words("\\b[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\\b", "i");
const isIdCell = (text) => REX.test(text) || UUID.test(text) || /^\d{2}-[A-Z]{1,8}-\d{2,}.*$/i.test(text.trim());

function pickTitle(cells, status) {
  const normalized = cells.map(normalizeTitle);
  const blocked = new Set(["contact journal", status.toLowerCase().trim()]);
  const titles = normalized.filter((cell) => {
    const lower = cell.toLowerCase();
    if (!cell || blocked.has(lower) || lower.startsWith("eic:") || lower.startsWith("adm:")) return false;
    return !isIdCell(cell) && !statusScore(cell) && cell.length > 20;
  });
  if (titles.length) return longest(titles);
  const long = normalized.filter((cell) => cell.length > 20);
  if (long.length) return longest(long);
  const id = pickId(cells);
  const short = normalized.filter(
    (cell) => !blocked.has(cell.toLowerCase()) && !statusScore(cell) && mayBeStatus(cell) && cell !== id,
  );
  return short.length ? longest(short) : normalized.at(-1) || "";
}

// ---------------------------------------------------------------------- status
const startsLikeNoStatus = (text) => NOT_A_STATUS.some((prefix) => text.toLowerCase().trim().startsWith(prefix));
const isStatusLine = (line) => Boolean(line.trim()) && !startsLikeNoStatus(line) && statusScore(line) > 0;

/** False for text that is clearly a number, date, person or link. */
function mayBeStatus(line) {
  const text = line.trim();
  if (isUnknownStatus(text) || text.length > 120 || startsLikeNoStatus(text)) return false;
  if (/^[A-Z]{2,4}\s*:/.test(text) || isIdCell(text)) return false;
  const rest = text
    .replace(words("\\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\b", "gi"), " ")
    .replace(words("\\b(?:am|pm|utc|gmt|est|edt)\\b", "gi"), " ");
  return /\p{L}{2,}/u.test(rest);
}

/** [year, month, day] of a date inside a text, or null. */
function dateIn(line) {
  let match = line.match(words("\\b(\\d{1,2})[-/\\s]([A-Za-z]{3,9})[-/\\s](\\d{2,4})\\b"));
  const month = match ? MONTHS.indexOf(match[2].toLowerCase().slice(0, 3)) + 1 : 0;
  if (month) return [Number(match[3]) + (Number(match[3]) < 100 ? 2000 : 0), month, Number(match[1])];
  match = line.match(words("\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b"));
  return match ? match.slice(1).map(Number) : null;
}

const count = (text, char) => text.split(char).length - 1;
function continues(line, next) {
  if (!line || !next) return false;
  if (count(line, "(") > count(line, ")") || next.toLowerCase() === "processing") return true;
  if (/^\(?\d{1,2}[-/\s][A-Za-z]{3,9}[-/\s]?\d{2,4}\)?$/.test(next)) return true;
  return /^\d{2,4}\)?$/.test(next) && /\([A-Za-z]{3,9}[-/\s]*$/.test(line);
}

/** Lines of a status cell, with a wrapped date put back on its status. */
function statusCell(cell) {
  const lines = linesOf(cell);
  const joined = [];
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].replace(/^(current\s+)?status\s*:?\s*/i, "").trim();
    if (index + 1 < lines.length && continues(line, lines[index + 1])) line = `${line} ${lines[(index += 1)]}`.trim();
    joined.push(line);
  }
  return joined;
}

function statusCellScore(cell) {
  const lines = statusCell(cell).filter(isStatusLine);
  if (!lines.length) return 0;
  const joined = linesOf(cell).join(" ").toLowerCase();
  let score = 10 + lines.length * 5;
  if (words("\\b(current\\s+)?status\\b").test(joined)) score += 25;
  if (lines.length > 1) score += 15;
  if (dateIn(lines[0])) score += 10;
  if (lines.some(dateIn)) score += 5;
  if (words("\\b(view submission|contact journal|manuscript files|submitting author)\\b").test(joined)) score -= 25;
  return clean(cell).length > 500 ? score - 10 : score;
}

// ScholarOne lists the newest status first, so the top line is the current one.
function pickStatus(cells, column) {
  if (column >= 0 && column < cells.length) {
    const lines = statusCell(cells[column]);
    const status = lines.find(isStatusLine) || lines.find(mayBeStatus);
    if (status) return status;
  }
  const best = cells
    .map((cell) => ({ cell, score: statusCellScore(cell) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)[0];
  if (best) return statusCell(best.cell).find(isStatusLine);
  return cells.flatMap(statusCell).find(isStatusLine) || pickLooseStatus(cells.map(clean).filter(Boolean));
}

function pickLooseStatus(cells) {
  const scored = cells
    .filter((cell) => cell.length <= 120 && statusScore(cell))
    .sort((a, b) => statusScore(b) - statusScore(a) || a.length - b.length);
  if (scored.length) return scored[0];
  const title = pickTitle(cells, "");
  const id = pickId(cells);
  return cells.find((cell) => cell !== id && normalizeTitle(cell) !== title && mayBeStatus(cell)) || "Unknown";
}

// ----------------------------------------------------------------------- table
const isStatusLabel = (label) => words("\\bstatus\\b", "i").test(label) && !words("\\bdate\\b", "i").test(label);

function columnLabels({ cells, labels = [], headers = [] }) {
  if (labels.some(isStatusLabel)) return labels;
  return headers.findLast((names) => names.length === cells.length && names.some(isStatusLabel)) || [];
}

function submissionDate(cells, labels) {
  for (const [index, label] of labels.entries()) {
    if (!words("\\bsubmitted\\b", "i").test(label) || isStatusLabel(label)) continue;
    const date = dateIn(clean(cells[index]));
    if (date) return date.map((part, place) => String(part).padStart(place ? 2 : 4, "0")).join("-");
  }
  return "";
}

const ROW_SIGNS = ["submitted", "review", "decision", "revision", "editor", "manuscript", "accept", "reject", "awaiting", "processing"];
const isManuscriptRow = (cells, id, title, status) =>
  Boolean((id || title.length > 20) && (status || ROW_SIGNS.some((sign) => cells.join(" ").toLowerCase().includes(sign))));

const revisionOf = (id) => Number(id.trim().match(/\.\s*R(\d+)\s*$/i)?.[1] || 0);
const withoutRevision = (id) => id.trim().replace(/\s*\.\s*R\d+$/i, "").trim();
function revisionIn(cells, id) {
  if (!id) return 0;
  const pattern = words(`${id.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?:\\s*\\.\\s*R(\\d+)\\b)?`, "i");
  const match = cells.map((cell) => cell.match(pattern)).find(Boolean);
  return Number(match?.[1] || 0) || revisionOf(id);
}

export function idQuality(id) {
  if (!id) return 0;
  if (NO_ID(id)) return -10;
  if (!/\d/.test(id)) return 1;
  return /[A-Za-z]/.test(id) ? 10 : 5;
}

function statusRank(status) {
  const text = status.toLowerCase();
  const has = (...list) => list.some((word) => text.includes(word));
  if (has("accept", "published", "in production", "in press")) return 100;
  if (has("reject", "withdrawn")) return 90;
  if (has("decision")) return 70;
  if (has("revision", "revise")) return 50;
  if (has("review")) return 40;
  return has("submitted") ? 30 : statusScore(text);
}

/** Of two rows about one paper, the one that tells its current state. */
function currentOf(one, other) {
  const draft = (row) => words("\\b(?:draft|unsubmitted|incomplete)\\b", "i").test(row.status);
  if (draft(one) !== draft(other)) return draft(other) ? one : other;
  if (one.revision !== other.revision) return other.revision > one.revision ? other : one;
  const gain = statusRank(other.status) - statusRank(one.status);
  const id = idQuality(other.id) > idQuality(one.id) ? other.id : one.id;
  if (gain > 0) return { ...other, id: idQuality(one.id) > idQuality(other.id) ? one.id : other.id };
  return gain === 0 ? { ...one, id } : one;
}

/**
 * Manuscripts of one page. `rows` are its table rows: {cells, labels, headers},
 * with the text of each cell, its label, and the header rows of its table.
 */
export function readRows(rows, url) {
  const found = new Map();
  for (const row of rows) {
    const cells = row.cells.map(clean).filter(Boolean);
    if (cells.length < 3 || isMenuRow(row.cells)) continue;
    const labels = columnLabels(row);
    const column = labels.findIndex(isStatusLabel);
    const status = pickStatus(row.cells, column);
    // The status column holds neither the title nor the number.
    const others = row.cells.filter((_, index) => index !== column).map(clean).filter(Boolean);
    const title = pickTitle(others, status);
    const id = pickId(others);
    if (!isManuscriptRow(cells, id, title, status)) continue;
    const record = {
      id: id || title.slice(0, 80),
      title: displayTitle(title),
      status: status || "Unknown",
      url,
      revision: revisionIn(others, id),
      submittedAt: submissionDate(row.cells, labels),
    };
    // Two numbers are two submissions, but 25-TIE-0003.R1 belongs to 25-TIE-0003.
    const base = withoutRevision(id);
    const key = (base ? `id:${base}` : identityTitle(title)).toLowerCase();
    found.set(key, found.has(key) ? currentOf(found.get(key), record) : record);
  }
  return [...found.values()];
}
