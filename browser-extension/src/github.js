// The only place that talks to GitHub. It reads the state repository and the run
// list, and writes the monitor's settings: Secrets and repository variables. It
// changes the state only to watch an ended paper again.

import { dateText } from "./model.js";
import { RUNS } from "./schedule.js";
import { seal } from "./seal.js";

const API = "https://api.github.com";
const DATA_PATH = "data/manuscripts.json";
const WORKFLOW = "monitor.yml";

export const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

async function request(path, token, { method, body, headers } = {}) {
  try {
    return await fetch(API + path, {
      method,
      body,
      headers: { Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", ...headers },
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error("连不上 GitHub，请检查网络");
  }
}

function explain(response, repo) {
  if (response.status === 401) return "Token 无效或已过期，请换一个";
  if (response.status === 403 || response.status === 429) return "GitHub 暂时拒绝了请求（权限不足或太频繁）";
  if (response.status === 404) return `读不到 ${repo} 里的稿件数据：仓库名不对，或 Token 没有这个仓库的 Contents 读取权限`;
  return `GitHub 返回了错误 ${response.status}`;
}

/** {data, etag}, or null when nothing changed since `etag`. */
export async function fetchManuscripts({ token, stateRepo }, etag) {
  const response = await request(`/repos/${stateRepo}/contents/${DATA_PATH}`, token, {
    headers: { Accept: "application/vnd.github.raw+json", ...(etag && { "If-None-Match": etag }) },
  });
  if (response.status === 304) return null;
  if (!response.ok) throw new Error(explain(response, stateRepo));
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("稿件数据不是有效的 JSON");
  }
  return { data, etag: response.headers.get("etag") || "" };
}

/** Latest runs, or null when they cannot be read. Never throws: it is extra information. */
export async function fetchRuns({ token, codeRepo }) {
  if (!codeRepo) return null;
  try {
    const response = await request(`/repos/${codeRepo}/actions/workflows/${WORKFLOW}/runs?per_page=${RUNS}`, token);
    if (!response.ok) return null;
    const { workflow_runs: runs } = await response.json();
    return runs.map((run) => ({
      at: Date.parse(run.created_at),
      conclusion: run.status === "completed" ? run.conclusion : null,
      title: String(run.display_title || ""),
      url: String(run.html_url || ""),
    }));
  } catch {
    return null;
  }
}

/** Which token was refused, by the date that GitHub's list of tokens shows, and GitHub's own words. */
async function refusal(response, repo, permission) {
  const expires = Date.parse(response.headers.get("github-authentication-token-expiration") || "");
  const { message } = await response.json().catch(() => ({}));
  const token = `扩展里存的 Token${expires ? `（${dateText(expires)} 到期）` : " "}`;
  return `${token}没有 ${repo} 的 ${permission} 读写权限（GitHub 回答 ${response.status}${message ? `：${message}` : ""}）`;
}

/** A request that needs `permission` for `repo`; errors carry its name when it is lacking. */
async function call(repo, permission, path, token, options) {
  const response = await request(`/repos/${repo}${path}`, token, options);
  if (response.ok) return response;
  const denied = response.status === 403 || response.status === 404;
  const error = new Error(denied ? await refusal(response, repo, permission) : explain(response, repo));
  error.permission = denied ? permission : "";
  error.missing = response.status === 404;
  error.refused = response.status < 500;
  error.status = response.status;
  throw error;
}

/** GitHub Secrets of the monitor repository. Values can be written, never read back. */
const secrets = ({ token, codeRepo }, path, options) => call(codeRepo, "Secrets", `/actions/secrets${path}`, token, options);
const variables = ({ token, codeRepo }, path, options) => call(codeRepo, "Variables", `/actions/variables${path}`, token, options);

export async function fetchSecretNames(settings) {
  const { secrets: list } = await (await secrets(settings, "?per_page=100")).json();
  return list.map((item) => item.name);
}

/** {key, key_id}: what `putSecret` needs to encrypt. */
export async function fetchPublicKey(settings) {
  return (await secrets(settings, "/public-key")).json();
}

export async function putSecret(settings, name, value, publicKey) {
  const body = JSON.stringify({ encrypted_value: seal(value, publicKey.key), key_id: publicKey.key_id });
  await secrets(settings, `/${name}`, { method: "PUT", body });
}

export async function deleteSecret(settings, name) {
  await secrets(settings, `/${name}`, { method: "DELETE" }).catch((error) => {
    if (!error.missing) throw error;
  });
}

/** {name: value} of all repository variables. */
export async function fetchVariables(settings) {
  const found = {};
  for (let page = 1; ; page += 1) {
    // GitHub never gives more than 30 at once.
    const { variables: list, total_count: total } = await (await variables(settings, `?per_page=30&page=${page}`)).json();
    for (const { name, value } of list) found[name] = value;
    if (!list.length || page * 30 >= total) return found;
  }
}

export async function setVariable(settings, name, value) {
  const body = JSON.stringify({ name, value });
  await variables(settings, `/${name}`, { method: "PATCH", body }).catch((error) => {
    // Unknown, or not allowed: creating it tells the two apart.
    if (!error.missing) throw error;
    return variables(settings, "", { method: "POST", body });
  });
}

export async function deleteVariable(settings, name) {
  await variables(settings, `/${name}`, { method: "DELETE" }).catch((error) => {
    if (!error.missing) throw error;
  });
}

/** Starts the monitor by hand; `mode` is "normal" or "test". */
export async function startRun({ token, codeRepo }, mode) {
  const body = JSON.stringify({ ref: "main", inputs: { mode, window: "manual" } });
  await call(codeRepo, "Actions", `/actions/workflows/${WORKFLOW}/dispatches`, token, { method: "POST", body }).catch((error) => {
    if (error.status === 422) error.message = `${codeRepo} 的 main 分支上没有可以手动运行的监控流程`;
    throw error;
  });
}

const fromBase64 = (text) => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, "")), (char) => char.charCodeAt(0)));
const toBase64 = (text) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));

/** Commits `change(data)` to the manuscript file and returns the new data. */
export async function changeManuscripts({ token, stateRepo }, message, change) {
  const path = `/contents/${DATA_PATH}`;
  for (let attempt = 1; ; attempt += 1) {
    const file = await (await call(stateRepo, "Contents", path, token)).json();
    const data = change(JSON.parse(fromBase64(file.content)));
    const content = toBase64(`${JSON.stringify(data, null, 2)}\n`);
    try {
      await call(stateRepo, "Contents", path, token, { method: "PUT", body: JSON.stringify({ message, content, sha: file.sha }) });
      return data;
    } catch (error) {
      // Somebody else saved in between: read again and repeat, once.
      if (error.status !== 409 || attempt > 1) throw error;
    }
  }
}
