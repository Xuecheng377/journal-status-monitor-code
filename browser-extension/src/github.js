// The only place that talks to GitHub. It reads the state repository and the run
// list, and writes the submission accounts (Secrets) and one variable that tells
// the monitor what this browser has just checked.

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
    const response = await request(`/repos/${codeRepo}/actions/workflows/${WORKFLOW}/runs?per_page=10`, token);
    if (!response.ok) return null;
    const { workflow_runs: runs } = await response.json();
    return runs.map((run) => ({
      at: Date.parse(run.created_at),
      conclusion: run.status === "completed" ? run.conclusion : null,
      title: String(run.display_title || ""),
    }));
  } catch {
    return null;
  }
}

/** GitHub Secrets of the monitor repository. Values can be written, never read back. */
async function secrets({ token, codeRepo }, path, options) {
  const response = await request(`/repos/${codeRepo}/actions/secrets${path}`, token, options);
  if (response.ok) return response;
  const error = new Error(
    response.status === 403 || response.status === 404
      ? `Token 没有 ${codeRepo} 的 Secrets 读写权限`
      : explain(response, codeRepo),
  );
  error.permission = response.status === 403 || response.status === 404;
  error.missing = response.status === 404;
  error.refused = response.status < 500;
  throw error;
}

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

/** Sets a variable of the monitor repository. False when the token may not do that. */
export async function putVariable({ token, codeRepo }, name, value) {
  const path = `/repos/${codeRepo}/actions/variables`;
  const body = JSON.stringify({ name, value });
  let response = await request(`${path}/${name}`, token, { method: "PATCH", body });
  if (response.status === 404) response = await request(path, token, { method: "POST", body });
  if (response.status === 403 || response.status === 404) return false;
  if (!response.ok) throw new Error(explain(response, codeRepo));
  return true;
}
