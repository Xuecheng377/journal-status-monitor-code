// The manuscripts this browser found itself, in the shape of the monitor's
// data/manuscripts.json, and how the two are put together.
import { parseTime } from "./model.js";
import { idQuality, identityTitle } from "./portal.js";
import { isEnded, isUnknownStatus, stageOf } from "./status.js";

const HISTORY_LIMIT = 60;
const stamp = (time) => new Date(time).toISOString();
const keyOf = ({ id, title }) =>
  idQuality(id) >= 5 ? `IEEE:id:${id.toLowerCase()}` : `IEEE:title:${identityTitle(title) || id || "unknown"}`;
const step = (status, now, start) => ({ at: stamp(now), status, stage: stageOf(status), ...(start && { start }) });

/** `own` after one look at a journal. A paper that is no longer listed stays as it was. */
export function absorb(own, manuscripts, now) {
  const next = { ...own };
  for (const { id, title, status, url, submittedAt } of manuscripts) {
    const key = keyOf({ id, title });
    const old = next[key];
    const checked = { last_checked: stamp(now) };
    if (isUnknownStatus(status) && old) {
      // Not being able to read the status is not a change of status.
      next[key] = { ...old, ...checked, stale: true };
    } else if (old?.archived) {
      next[key] = { ...old, ...checked };
    } else {
      const history = old ? [...old.history] : [step(status, now, true)];
      if (old && old.status !== status) history.push(step(status, now));
      const submitted = submittedAt || old?.submitted_at;
      const held = Boolean(old?.archive_suppressed) && old.suppress_until_status === status;
      next[key] = {
        id, title, status, url, source: "IEEE", stage: stageOf(status), archived: isEnded(status) && !held, ...checked,
        first_seen: old?.first_seen || stamp(now),
        history: history.slice(-HISTORY_LIMIT),
        ...(submitted && { submitted_at: submitted }),
        ...(isUnknownStatus(status) && { stale: true }),
        ...(held && { archive_suppressed: true, suppress_until_status: status, unarchived_at: old.unarchived_at }),
      };
    }
  }
  return next;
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

/**
 * The monitor's file and this browser's own records as one. The one that looked
 * last knows the status. The monitor saves its file only when something changed,
 * so an old time there never hides a change.
 */
export function combine(cloud, own) {
  const merged = { ...cloud };
  for (const [key, mine] of Object.entries(own || {})) {
    const theirs = merged[key];
    if (!theirs || typeof theirs !== "object") {
      merged[key] = mine;
      continue;
    }
    const newest = (parseTime(mine.last_checked) || 0) >= (parseTime(theirs.last_checked) || 0) ? mine : theirs;
    const seen = [theirs, mine].filter((record) => record.first_seen).sort((a, b) => parseTime(a.first_seen) - parseTime(b.first_seen));
    merged[key] = {
      ...theirs,
      ...newest,
      first_seen: seen[0]?.first_seen,
      submitted_at: newest.submitted_at || theirs.submitted_at || mine.submitted_at,
      stale: newest.stale,
      history: mergeHistory(theirs.history, mine.history),
    };
  }
  return merged;
}
