// The manuscripts this browser found itself, in the shape of the monitor's
// data/manuscripts.json, and how the two are put together.
import { siteOf } from "./journals.js";
import { parseTime } from "./model.js";
import { idQuality, identityTitle } from "./portal.js";
import { isEnded, isUnknownStatus, stageOf } from "./status.js";

const HISTORY_LIMIT = 60;
const DAY = 24 * 60 * 60 * 1000;
// A paper that is off the list for so long is dropped, as in storage.py.
const RETENTION_DAYS = 30;
const stamp = (time) => new Date(time).toISOString();

// Which record a row belongs to is decided as in storage.py, or one paper would
// be stored under two keys and show up twice.

/** False when the row had no manuscript number and carries its title instead. */
export const hasNumber = ({ id, title }) => idQuality(String(id || "")) >= 5 && !identityTitle(title).startsWith(identityTitle(id));
const keyOf = (record) =>
  hasNumber(record) ? `IEEE:id:${record.id.toLowerCase()}` : `IEEE:title:${identityTitle(record.title) || record.id || "unknown"}`;
/** "" when the record has no address, or none that is one. */
const siteIn = ({ url }) => (URL.canParse(url) ? siteOf(url) : "");
const paperOf = (record) => (identityTitle(record.title) ? `${siteIn(record)}\n${identityTitle(record.title)}` : "");
const isDraft = (status) => isUnknownStatus(status) || /draft|incomplete|unsubmitted/i.test(status);

/** The key of the record a row belongs to; "" for a new paper, null for a row that says nothing new. */
function findRecord(own, row, touched) {
  const known = Object.keys(own).find((key) => String(own[key].id || "").toLowerCase() === row.id.toLowerCase());
  if (known) return known;
  const paper = paperOf(row);
  const same = Object.keys(own).filter((key) => paper && paperOf(own[key]) === paper);
  const free = (keys) => keys.filter((key) => !touched.has(key));
  const nameless = same.filter((key) => !hasNumber(own[key]));
  // The paper that was waiting for its number.
  if (hasNumber(row)) return free(nameless).find((key) => !own[key].archived && !isDraft(own[key].status)) || "";
  if (nameless.length) return nameless[0];
  const numbered = same.filter((key) => hasNumber(own[key]));
  const ongoing = numbered.filter((key) => !own[key].archived);
  const ended = numbered.filter((key) => own[key].status === row.status);
  for (const keys of [ongoing, ended]) if (keys.length) return free(keys).sort().at(-1) || null;
  return numbered.length && isDraft(row.status) ? null : "";
}

const step = (status, now, start) => ({ at: stamp(now), status, stage: stageOf(status), ...(start && { start }) });

/** `own` after one look at the journal at `site` (see siteOf). */
export function absorb(own, manuscripts, now, site) {
  const next = { ...own };
  const touched = new Set();
  // Rows with a number first: they decide what a row without one can be.
  for (const row of [...manuscripts].sort((a, b) => hasNumber(b) - hasNumber(a))) {
    const found = findRecord(next, row, touched);
    if (found === null) continue;
    const { missing_since: _gone, ...old } = next[found] || {};
    const { title, status, url, submittedAt } = row;
    const id = !hasNumber(row) && old.id ? old.id : row.id;
    const key = keyOf({ id, title });
    if (found && found !== key) delete next[found];
    touched.add(key);
    next[key] = look(found ? old : null, { id, title, status, url, submittedAt }, now);
  }
  for (const [key, record] of Object.entries(next)) {
    if (touched.has(key) || record.archived || siteIn(record) !== site) continue;
    const since = record.missing_since || stamp(now);
    if (now - parseTime(since) >= RETENTION_DAYS * DAY) delete next[key];
    else next[key] = { ...record, missing_since: since };
  }
  return next;
}

/** One record after one look at its row. */
function look(old, { id, title, status, url, submittedAt }, now) {
  const checked = { last_checked: stamp(now) };
  // Not being able to read the status is not a change of status.
  if (old && isUnknownStatus(status)) return { ...old, ...checked, stale: true };
  if (old?.archived) return { ...old, ...checked };
  const history = old ? [...old.history] : [step(status, now, true)];
  if (old && old.status !== status) history.push(step(status, now));
  const submitted = submittedAt || old?.submitted_at;
  const held = Boolean(old?.archive_suppressed) && old.suppress_until_status === status;
  return {
    id, title, status, url, source: "IEEE", stage: stageOf(status), archived: isEnded(status) && !held, ...checked,
    first_seen: old?.first_seen || stamp(now),
    history: history.slice(-HISTORY_LIMIT),
    ...(submitted && { submitted_at: submitted }),
    ...(isUnknownStatus(status) && { stale: true }),
    ...(held && { archive_suppressed: true, suppress_until_status: status, unarchived_at: old.unarchived_at }),
  };
}

/** An ended record that is to be watched again, as in storage.py: it ends anew once its status changes. */
export function resume({ archived: _archived, archived_at: _at, archive_reason: _reason, ...record }, at) {
  return { ...record, archive_suppressed: true, suppress_until_status: record.status || "", unarchived_at: at, last_checked: at };
}

/** Both timelines in one: in order of time, each change once. */
function mergeHistory(one = [], other = []) {
  const all = [...one, ...other].filter((item) => parseTime(item?.at)).sort((a, b) => parseTime(a.at) - parseTime(b.at));
  return all
    .filter((item, index) => !index || item.status !== all[index - 1].status)
    .map(({ start, ...item }, index) => (index || !start ? item : { ...item, start }));
}

/** Where `records` keep the paper of `record`, also while only one of the two has its number. */
function keyIn(records, key, record) {
  if (records[key]) return key;
  const paper = paperOf(record);
  const twin = Object.keys(records).find((one) => {
    const other = records[one];
    return paper && other && paperOf(other) === paper && hasNumber(other) !== hasNumber(record) && Boolean(other.archived) === Boolean(record.archived);
  });
  return twin || key;
}

/**
 * The monitor's file and this browser's own records as one. The one that looked
 * last knows the status. The monitor saves its file only when something changed,
 * so an old time there never hides a change.
 */
export function combine(cloud, own) {
  const merged = { ...cloud };
  for (const [mineKey, mine] of Object.entries(own || {})) {
    const theirKey = keyIn(merged, mineKey, mine);
    const theirs = merged[theirKey];
    if (!theirs || typeof theirs !== "object") {
      merged[mineKey] = mine;
      continue;
    }
    delete merged[theirKey];
    const key = hasNumber(mine) ? mineKey : theirKey;
    const newest = (parseTime(mine.last_checked) || 0) >= (parseTime(theirs.last_checked) || 0) ? mine : theirs;
    const seen = [theirs, mine].filter((record) => record.first_seen).sort((a, b) => parseTime(a.first_seen) - parseTime(b.first_seen));
    merged[key] = {
      ...theirs,
      ...newest,
      id: (hasNumber(mine) ? mine : theirs).id,
      first_seen: seen[0]?.first_seen,
      submitted_at: newest.submitted_at || theirs.submitted_at || mine.submitted_at,
      stale: newest.stale,
      missing_since: newest.missing_since,
      history: mergeHistory(theirs.history, mine.history),
    };
  }
  return merged;
}
