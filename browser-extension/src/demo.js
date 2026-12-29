// Made-up manuscripts, so that the extension can be tried without any account.
import { isEnded, stageOf } from "./status.js";

const DAY = 24 * 60 * 60 * 1000;
const PAPERS = [
  ["26-TIE-0101", "tie-ieee", "Sample Paper on Vibration Damping for Flexible Stages", [[87, "Submitted"], [80, "Awaiting AE Assignment"], [61, "Under Review"], [1, "Awaiting EIC Decision"]]],
  ["26-TIE-0102", "tie-ieee", "A Second Sample Paper About Observers with Limited Measurements", [[3, "Awaiting Admin Processing"]]],
  ["TASE-2026-0007", "t-ase", "Sample Study of Scheduling in Small Workshops", [[120, "Submitted"], [100, "Under Review"], [10, "Major Revision"]]],
  ["TFS-2026-0003", "tfs-ieee", "Sample Study of Rule Reduction for Imaginary Controllers", [[70, "Submitted"], [48, "Under Review"], [6, "Accept"]]],
  ["TFS-2025-0001", "tfs-ieee", "Sample Study of Rule Reduction for Imaginary Controllers", [[260, "Submitted"], [130, "Reject and Resubmit"]]],
];

export function sampleData(now) {
  const at = (days) => new Date(now - days * DAY).toISOString();
  return Object.fromEntries(
    PAPERS.map(([id, site, title, steps]) => {
      const status = steps.at(-1)[1];
      const first = at(steps[0][0]);
      const record = {
        id, title, status, source: "IEEE", url: `https://mc.manuscriptcentral.com/${site}`, stage: stageOf(status), archived: isEnded(status),
        first_seen: first, last_checked: at(0), submitted_at: first.slice(0, 10),
        history: steps.map(([days, text], index) => ({ at: at(days), status: text, stage: stageOf(text), ...(!index && { start: true }) })),
      };
      return [`IEEE:id:${id.toLowerCase()}`, record];
    }),
  );
}
