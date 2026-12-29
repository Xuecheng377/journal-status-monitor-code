// The "投稿账号" tab: which journals to check, with which account, and from where.
import { addressOf, JOURNALS, siteOf } from "./src/journals.js";
import { agoText, journalOf } from "./src/model.js";
import { el, send } from "./src/view.js";

const TOKENS = "https://github.com/settings/personal-access-tokens";
const $ = (id) => document.getElementById(id);
const form = $("account-form");
const picked = new Set();
let editing = null;
let connected = false;
let fresh = false;
let list = [];

function note(tone, ...content) {
  $("account-note").className = `result ${tone}`;
  $("account-note").replaceChildren(...content);
  // The form is long: its buttons may be a screen below this line.
  if (tone === "bad") $("account-note").scrollIntoView({ block: "nearest" });
}

function showProblem({ problem, permission }) {
  if (!permission) return note("bad", problem);
  return note(
    "bad",
    `${problem}。点进你的 Token，把 Secrets 改成 Read and write，再回来重试。`,
    el("a", { href: TOKENS, target: "_blank", rel: "noreferrer" }, "去 GitHub 改权限"),
    el("a", { href: "#accounts", onclick: (event) => (event.preventDefault(), openAccounts()) }, "重试"),
  );
}

// -------------------------------------------------------------- journal picker
function renderJournals() {
  const words = form.find.value.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = JOURNALS.filter(([code, name, short]) => picked.has(code) || words.every((word) => `${code} ${name} ${short}`.toLowerCase().includes(word)));
  $("journals").replaceChildren(
    ...matches.map(([code, name, short]) => {
      const box = el("input", { type: "checkbox", value: code, checked: picked.has(code) });
      box.addEventListener("change", () => {
        if (!box.checked) picked.delete(code);
        else {
          // An account that is being changed belongs to one journal.
          if (editing) picked.clear();
          picked.add(code);
          if (editing) renderJournals();
        }
        showPicked();
      });
      return el("label", { class: "check" }, box, el("b", {}, short), name);
    }),
    matches.length ? "" : el("p", { class: "muted" }, "没有找到。可以在下面直接填网址。"),
  );
}

function showPicked() {
  const names = JOURNALS.filter(([code]) => picked.has(code)).map(([, , short]) => short);
  $("picked").textContent = names.length ? `已选 ${names.length} 本：${names.join("、")}` : "可以选多本。每本期刊都要能用下面这组账号登录。";
}

// While an account with a known journal is changed, the choice is not on screen.
const chosenUrls = () => (editing?.url ? [editing.url] : [...[...picked].map(addressOf), form.url.value.trim()].filter(Boolean));

// ------------------------------------------------------------------------ form
const titleOf = (account) => (account.url ? journalOf(account.url, account.system).name : `${account.system} 账号（${account.slot}）`);

function openForm(account = null) {
  editing = account;
  form.reset();
  picked.clear();
  $("account-title").textContent = account ? `修改：${titleOf(account)}` : "添加投稿账号";
  // The journal of an account stays what it is, unless it was never known.
  $("which").hidden = Boolean(account?.url);
  form.email.value = account?.email || "";
  form.email.placeholder = account && !account.email && !account.missing.includes("邮箱") ? "已保存，留空表示不修改" : "";
  form.password.placeholder = account && !account.missing.includes("密码") ? "已保存，留空表示不修改" : "";
  form.here.checked = account ? Boolean(account.login) : true;
  $("cloud-choice").hidden = !connected;
  // Accounts whose journal cannot be seen may be the very ones being added.
  const unknown = list.filter((one) => one.slot && !one.url).length;
  form.cloud.checked = connected && (account ? Boolean(account.slot) : !unknown);
  $("cloud-hint").textContent =
    !account && unknown ? `云端已有 ${unknown} 组在别处填的账号，看不出是哪本期刊。如果就是这本，不用再勾选。` : "加密后存进你仓库的 GitHub Secrets。";
  renderJournals();
  showPicked();
  form.hidden = false;
  $("account-add").hidden = true;
  // Without any account there is no list to go back to.
  $("account-cancel").hidden = !list.length;
  $("account-demo").hidden = !fresh || Boolean(list.length);
  (account?.url ? form.email : form.find).focus({ preventScroll: !account });
}

function closeForm() {
  form.reset();
  picked.clear();
  editing = null;
  form.hidden = true;
  $("account-add").hidden = false;
}

// ------------------------------------------------------------------------ list
function hereText({ checkedAt, problem, count }) {
  if (problem) return problem;
  return checkedAt ? `${agoText(checkedAt, Date.now())}查到 ${count} 篇` : "等待第一次检查";
}

function row(account) {
  const { login, slot, missing } = account;
  const facts = account.email || account.url ? [account.email, account.url && siteOf(account.url)].filter(Boolean).join(" · ") : "网址和邮箱是在别处填的，GitHub 不允许读出来";
  return el(
    "div",
    { class: "account", "data-id": login?.site || slot },
    el("div", {}, el("b", {}, titleOf(account)), el("small", {}, facts), login && el("small", { class: login.problem ? "bad" : "" }, `浏览器：${hereText(login)}`)),
    login && el("span", { class: `chip ${login.problem ? "bad" : "good"}` }, login.rejected ? "已停用" : "浏览器"),
    slot && el("span", { class: `chip ${missing.length ? "bad" : "good"}` }, missing.length ? `云端缺${missing.join("、")}` : "云端"),
    el("button", { type: "button", onclick: () => (note(""), openForm(account)) }, "修改"),
    el("button", { type: "button", class: "danger", onclick: () => remove(account) }, "删除"),
  );
}

function show(answer) {
  ({ connected, fresh, accounts: list } = answer);
  $("account-list").replaceChildren(...list.map(row));
  if (list.length) closeForm();
  else openForm();
  if (answer.trouble) showProblem({ problem: answer.trouble, permission: answer.permission });
  else if (list.some((account) => account.missing.length)) note("bad", "云端有账号没填完整。补全或删除之前，云端检查会失败。");
}

/** New check results for the accounts on screen; leaves an open form alone. */
export function updateAccounts(logins) {
  if ($("accounts").hidden || !list.length) return;
  for (const { login } of list) {
    const now = login && logins[login.site];
    if (!now) continue;
    // "Saved, checking now" is over once there is a result.
    if (now.triedAt > (login.triedAt || 0) && $("account-note").classList.contains("good")) note("");
    Object.assign(login, now);
  }
  $("account-list").replaceChildren(...list.map(row));
}

async function remove(account) {
  const where = [account.login && "这台电脑", account.slot && "GitHub"].filter(Boolean).join("和");
  if (!confirm(`从${where}删除“${titleOf(account)}”？以后不再检查这个账号，已有的稿件记录会保留。`)) return;
  note("", "正在删除…");
  const answer = await send("removeAccount", { site: account.login?.site || "", slot: account.slot });
  if (answer.problem) return showProblem(answer);
  note("good", "已删除。");
  show(answer);
}

export async function openAccounts() {
  if (!$("account-list").children.length) note("", "正在读取…");
  $("account-add").hidden = true;
  form.hidden = true;
  const answer = await send("accounts");
  if (answer.problem) return showProblem(answer);
  note("");
  show(answer);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("[type=submit]");
  const { here, cloud } = { here: form.here.checked, cloud: connected && form.cloud.checked };
  button.disabled = true;
  note("", "正在保存…");
  const answer = await send("saveAccount", {
    input: { site: editing?.login?.site || "", slot: editing?.slot || "", urls: chosenUrls(), email: form.email.value, password: form.password.value, here, cloud },
  });
  button.disabled = false;
  // On a problem the form stays filled in, so saving again is one click.
  if (answer.problem) return showProblem(answer);
  note("good", [here && "已保存。浏览器马上开始检查，标签栏会短暂多出一个标签页。", cloud && "云端下一次检查时开始使用。"].filter(Boolean).join(""));
  show(answer);
});

form.find.addEventListener("input", renderJournals);
// Enter in the search field must not send the form.
form.find.addEventListener("keydown", (event) => event.key === "Enter" && event.preventDefault());
$("account-add").addEventListener("click", () => {
  note("");
  openForm();
});
$("account-cancel").addEventListener("click", closeForm);
$("account-demo").addEventListener("click", async () => {
  await send("demo", { on: true });
  location.hash = "#papers";
});
