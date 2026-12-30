const DEFAULT_OWNER = "Xuecheng377";
const DEFAULT_REPO = "journal-status-monitor";
const DEFAULT_WORKFLOW = "monitor.yml";
const DEFAULT_REF = "main";

// When to check is kept in the repository variable CHECK_SCHEDULE, written by the
// browser extension (browser-extension/src/schedule.js):
//   {"hours":[0,4,8,12,16,20],"reportDay":1,"reportHour":8}   Beijing time, 0 = Sunday
// Without it, or while it cannot be read, the [vars] of wrangler.toml apply, and
// without those the defaults below. The cron wakes the Worker every hour, so a new
// schedule needs no deployment.
const SCHEDULE_VARIABLE = "CHECK_SCHEDULE";
const DEFAULT_REPORT_HOUR = 8; // Beijing hour for the weekly report
const DEFAULT_REPORT_DAY = 1; // 1 = Monday; Sunday is 0 or 7
const DEFAULT_NORMAL_HOURS = "0,4,8,12,16,20"; // Beijing hours: one check every 4 hours
const DEFAULT_WINDOW_MINUTE = 17; // first minute of the weekly report window
const DEFAULT_WINDOW_TOLERANCE_MINUTES = 20; // covers the :17 start + :27/:37 fallbacks
const DEFAULT_LOOKBACK_MINUTES = 45;

function beijingTime(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatBeijingTime(date = new Date()) {
  const bj = beijingTime(date);
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(
    bj.getUTCHours(),
  )}:${pad(bj.getUTCMinutes())}:${pad(bj.getUTCSeconds())}`;
}

function toInt(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function parseHourList(value, fallback) {
  const text = value === undefined || value === null || value === "" ? fallback : value;
  const hours = String(text)
    .split(/[,\s]+/)
    .map((item) => Number.parseInt(item, 10))
    .filter((hour) => Number.isInteger(hour) && hour >= 0 && hour <= 23);
  return new Set(hours.length ? hours : fallback.split(",").map((item) => Number.parseInt(item, 10)));
}

function scheduleConfig(env = {}) {
  const windowMinute = toInt(env.WINDOW_MINUTE, DEFAULT_WINDOW_MINUTE);
  return {
    reportHour: toInt(env.DAILY_REPORT_HOUR, DEFAULT_REPORT_HOUR),
    reportDay: toInt(env.WEEKLY_REPORT_DAY, DEFAULT_REPORT_DAY) % 7,
    normalHours: parseHourList(env.NORMAL_HOURS, DEFAULT_NORMAL_HOURS),
    windowMinute,
    // Normal checks have their own first minute. Without it they share the
    // report's, which is what deployments from before NORMAL_MINUTE expect.
    normalMinute: toInt(env.NORMAL_MINUTE, windowMinute),
    tolerance: toInt(env.WINDOW_TOLERANCE_MINUTES, DEFAULT_WINDOW_TOLERANCE_MINUTES),
    lookbackMinutes: toInt(env.LOOKBACK_MINUTES, DEFAULT_LOOKBACK_MINUTES),
  };
}

/** The variable's text as [vars] entries, or {} when it makes no sense. */
function scheduleVars(text) {
  try {
    const { hours, reportDay, reportHour } = JSON.parse(text);
    const within = (value, last) => Number.isInteger(value) && value >= 0 && value <= last;
    if (!Array.isArray(hours) || !hours.length || !hours.every((hour) => within(hour, 23))) return {};
    if (!within(reportDay, 6) || !within(reportHour, 23)) return {};
    return { NORMAL_HOURS: hours.join(","), WEEKLY_REPORT_DAY: String(reportDay), DAILY_REPORT_HOUR: String(reportHour) };
  } catch {
    return {};
  }
}

/** `env` with the schedule from the repository. Never throws: an old schedule beats none. */
async function withSchedule(env) {
  const owner = env.GITHUB_OWNER || DEFAULT_OWNER;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  try {
    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/variables/${SCHEDULE_VARIABLE}`, {
      headers: githubHeaders(env.GITHUB_TOKEN),
    });
    // 404: never set. 403: the token lacks "Variables: read".
    if (!response.ok) {
      console.log(`No schedule from the repository (${response.status}); using wrangler.toml.`);
      return env;
    }
    return { ...env, ...scheduleVars((await response.json()).value) };
  } catch (error) {
    console.log(`Schedule lookup failed (${error.message}); using wrangler.toml.`);
    return env;
  }
}

function resolveWindow(date = new Date(), env = {}) {
  const config = scheduleConfig(env);
  const bj = beijingTime(date);
  const day = bj.getUTCDay();
  const hour = bj.getUTCHours();
  const minute = bj.getUTCMinutes();

  // On the report day the weekly report takes over its whole hour.
  const isReport = day === config.reportDay && hour === config.reportHour;
  if (!isReport && !config.normalHours.has(hour)) {
    return null;
  }
  const mode = isReport ? "daily_report" : "normal";
  const firstMinute = isReport ? config.windowMinute : config.normalMinute;

  // Cloudflare fires exactly on the cron minute, but wake-ups can arrive a few
  // minutes late. Accept the whole window instead of demanding the exact
  // minute, which used to drop the window silently.
  const offset = minute - firstMinute;
  if (offset < 0 || offset > config.tolerance) {
    return null;
  }

  const stamp = `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`;
  return {
    mode,
    key: `${stamp}T${pad(hour)}`,
    label: `${stamp} ${pad(hour)}:${pad(firstMinute)}`,
    minutesLate: offset,
  };
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "journal-status-external-scheduler",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function getWorkflowRuns(env, token) {
  const owner = env.GITHUB_OWNER || DEFAULT_OWNER;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const workflow = env.GITHUB_WORKFLOW || DEFAULT_WORKFLOW;
  const response = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=20`,
    {
      headers: githubHeaders(token),
    },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub run lookup failed: ${response.status} ${body}`);
  }

  return response.json();
}

async function alreadyDispatchedForWindow(env, token, window) {
  const runs = await getWorkflowRuns(env, token);
  const threshold = Date.now() - scheduleConfig(env).lookbackMinutes * 60 * 1000;
  return (runs.workflow_runs || []).some((run) => {
    const createdAt = Date.parse(run.created_at || "");
    if (!Number.isFinite(createdAt) || createdAt < threshold) {
      return false;
    }
    const title = String(run.display_title || "");
    const sameWindow = title.includes(`window=${window.key}`) || title.includes(`window=${window.label}`);
    if (!sameWindow) {
      return false;
    }
    // A queued or successful run already covers this window. Any other end is
    // worth another try at the fallback minute: GitHub also cancels a waiting
    // run when a newer one takes its place, and stops one that takes too long.
    return run.status !== "completed" || run.conclusion === "success";
  });
}

async function dispatchWorkflow(env, window) {
  const owner = env.GITHUB_OWNER || DEFAULT_OWNER;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const workflow = env.GITHUB_WORKFLOW || DEFAULT_WORKFLOW;
  const ref = env.GITHUB_REF || DEFAULT_REF;
  const token = env.GITHUB_TOKEN;

  if (!token) {
    throw new Error("Missing GITHUB_TOKEN secret.");
  }

  if (await alreadyDispatchedForWindow(env, token, window)) {
    console.log(`Skipped duplicate fallback for Beijing window ${window.label}.`);
    return "skipped";
  }

  const response = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        ...githubHeaders(token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref,
        inputs: {
          mode: window.mode,
          window: window.key,
        },
      }),
    },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub dispatch failed: ${response.status} ${body}`);
  }
  return "triggered";
}

export default {
  async scheduled(event, env, ctx) {
    const scheduledAt = event.scheduledTime ? new Date(event.scheduledTime) : new Date();
    ctx.waitUntil(
      withSchedule(env).then(async (current) => {
        const window = resolveWindow(scheduledAt, current);
        if (!window) {
          console.log("Outside configured Beijing trigger windows; skipped.");
          return;
        }
        const result = await dispatchWorkflow(current, window);
        console.log(
          `${result} GitHub workflow_dispatch with mode=${window.mode}, window=${window.key}, ` +
            `${window.minutesLate} minute(s) into the window.`,
        );
      }),
    );
  },

  async fetch(request, vars) {
    const env = await withSchedule(vars);
    const config = scheduleConfig(env);
    const window = resolveWindow(new Date(), env);
    return Response.json({
      ok: true,
      beijingTime: formatBeijingTime(),
      modeIfScheduledNow: window?.mode || null,
      windowIfScheduledNow: window?.key || null,
      schedule: {
        reportDay: config.reportDay,
        reportHour: config.reportHour,
        normalHours: Array.from(config.normalHours).sort((a, b) => a - b),
        windowMinute: config.windowMinute,
        normalMinute: config.normalMinute,
        windowToleranceMinutes: config.tolerance,
      },
    });
  },
};

// Exported for the node test suite; the Worker runtime only uses default.
export { resolveWindow, scheduleConfig, scheduleVars, beijingTime };