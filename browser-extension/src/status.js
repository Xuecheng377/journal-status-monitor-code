// What a status text means. The same rules as the monitor (config.py, stages.py),
// because both may look at the same manuscript; tests/portal_cases.json holds
// the examples both sides are checked against.

const WORD = "[\\p{L}\\p{N}_]";
const EDGE = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
/** A regular expression whose \b knows letters beyond a-z, as in Python. */
export const words = (source, flags = "") => new RegExp(source.replaceAll("\\b", EDGE), `${flags}u`);

const UNKNOWN = new Set(["", "unknown", "n/a", "na", "none", "null", "-"]);

export function normalizeStatus(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:current\s+)?status\s*:?\s*/, "")
    .replace(/\([^()]*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .:-]+|[ .:-]+$/g, "");
}
export const isUnknownStatus = (value) => UNKNOWN.has(normalizeStatus(value));

// First match wins: outcomes before the steps that lead to them.
const STAGE_RULES = [
  ["rejected", "reject|declined to publish|\\bnot accepted"],
  ["draft", "\\b(?:draft|unsubmitted|incomplete)\\b"],
  ["withdrawn", "\\bwithdr(?:awn|ew|awal)"],
  ["transferred", "\\btransferred\\b|\\btransfer completed?\\b"],
  ["submitted", "\\brevis(?:ion|ed manuscript)\\b.{0,20}\\b(?:submitted|received)\\b"],
  ["other", "\\bnot yet accepted"],
  ["review", "\\b(?:reviewers?|referees?|invitations?)\\b.{0,20}\\baccept|\\baccepted (?:for (?:peer )?|to )review"],
  [
    "revision",
    "\\baccept.*(?:\\brevisions?\\b|(?<!without )\\b(?:minor|major|with) changes?\\b|\\bcorrections?\\b" +
      "|\\bsubject to\\b|\\bpending\\b)|\\b(?:conditional|provisional)(?:ly)? accept",
  ],
  ["accepted", "\\baccept|\\bpublish(?:ed|er)\\b|\\bproduction\\b|\\bin press\\b|\\bcopy-?editing\\b|\\bonline\\b"],
  ["revision", "\\brevise\\b|\\brevisions?\\b|\\b(?:returned|sent back) to (?:the )?authors?\\b"],
  ["decision", "\\bdecision\\b|\\brecommendation\\b|\\breviews? completed?\\b"],
  ["editor", "\\breviewer (?:assignment|selection|invitation)\\b|\\b(?:editor(?:ial)?|initial|internal) review\\b"],
  ["review", "\\breview|\\breferee"],
  ["editor", "\\beditor|\\b(?:ae|eic|ade|se)\\b|\\bassignment\\b|\\b(?:consideration|evaluation|assessment)\\b"],
  ["submitted", "\\bsubmitted\\b|\\breceived\\b|\\badmin|\\bprocessing\\b|\\bcheck(?:list)?\\b|\\bscreening\\b"],
].map(([stage, source]) => [stage, words(source)]);

export function stageOf(status) {
  const text = normalizeStatus(status);
  if (UNKNOWN.has(text)) return "other";
  return STAGE_RULES.find(([, rule]) => rule.test(text))?.[0] || "other";
}

const ENDED = ["accept", "published", "online", "withdrawn", "transferred"];
// Phrases that hold one of the words above but do not end anything.
const NOT_ENDED = [
  "reviews completed", "awaiting", "in process", "in progress", "resubmit", "resubmission", "decline to review",
  "declined to review", "under review", "with editor", "with reviewer", "pending", "decision", "not accepted", "not yet",
  "required reviews completed", "revision", "minor change", "major change", "with change", "correction", "conditional",
  "provisional", "subject to", "reviewer", "referee", "invitation", "for review", "for peer review",
].map((phrase) => new RegExp(`(?<![a-z])${phrase}`));

/** True when the paper needs no more watching. "reject" always ends it. */
export function isEnded(status) {
  const text = normalizeStatus(status);
  if (UNKNOWN.has(text)) return false;
  if (text.includes("reject")) return true;
  if (NOT_ENDED.some((phrase) => phrase.test(text))) return false;
  return ENDED.some((word) => text.includes(word)) || text.includes("declined to publish");
}
