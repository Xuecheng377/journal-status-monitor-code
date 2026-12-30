// The "云端监控" tab: how the monitor on GitHub is doing, and its settings.
import { dateText } from "./src/model.js";
import { DAYS, nextWindow, readRuns, today } from "./src/schedule.js";
import { el, send, showProblem } from "./src/view.js";

const $ = (id) => document.getElementById(id);
const RUNS_SHOWN = 10;
const SAVED = "已保存，留空表示不修改";
const two = (hour) => String(hour).padStart(2, "0");

// ---------------------------------------------------------------------- status
let timer = 0;

/** Shows the runs. While one is under way, asks again for its result. */
export function updateCloud({ settings, state, schedule }) {
  clearTimeout(timer);
  if ($("cloud").hidden) return;
  const now = Date.now();
  const runs = state.runs && readRuns(state.runs);
  const { planned, done, missed } = today(schedule, state.runs, now);
  const passed = runs?.find((run) => run.state === "good" && !run.test);
  const lines = [
    ["上次成功", passed ? dateText(passed.at, true) : "还没有"],
    ["今天完成", `${done} / ${planned} 次`],
    ["下次检查", dateText(nextWindow(schedule, now).at, true)],
  ];
  $("cloud-facts").replaceChildren(...lines.map(([name, value]) => el("div", {}, el("dt", {}, name), el("dd", {}, value))));
  $("cloud-missed").hidden = !missed;
  $("cloud-missed").textContent = `今天有 ${missed} 次到时间没有成功。刚改过检查时间的话，请确认 Cloudflare 定时器已经更新。`;
  $("cloud-runs").replaceChildren(
    ...(runs || []).slice(0, RUNS_SHOWN).map((run) =>
      el(
        "li",
        {},
        el("time", {}, dateText(run.at, true)),
        el("span", {}, `${run.kind}${run.manual ? "（手动）" : ""}`),
        el("span", { class: `chip ${run.state}` }, run.result),
        run.url && el("a", { href: run.url, target: "_blank", rel: "noreferrer" }, "看记录"),
      ),
    ),
    runs?.length ? "" : el("li", { class: "muted" }, runs ? "还没有运行过。" : "看不到运行记录：Token 需要监控仓库的 Actions 权限。"),
  );
  const working = Boolean(runs?.some((run) => run.state === "busy" && !run.test));
  $("cloud-run").disabled = working;
  $("cloud-run").textContent = working ? "正在检查…" : "立即检查一次";
  $("cloud-guide").href = `https://github.com/${settings.codeRepo}/blob/main/cloudflare-scheduler/README.md`;
  if (runs?.some((run) => run.state === "busy")) lookAgain(20);
}

function lookAgain(seconds) {
  clearTimeout(timer);
  timer = setTimeout(() => !$("cloud").hidden && document.visibilityState === "visible" && send("check"), seconds * 1000);
}

async function start(mode, button, note, text) {
  button.disabled = true;
  say(note, "", "正在通知 GitHub…");
  const answer = await send("run", { mode });
  button.disabled = false;
  if (answer.problem) return showProblem($(note), answer);
  say(note, "good", text);
  // The new run is not in GitHub's list at once.
  return lookAgain(8);
}

// ----------------------------------------------------------------------- forms
function say(id, tone, text) {
  $(id).className = `result ${tone}`;
  $(id).textContent = text;
}

const FORMS = {
  mail: {
    action: "saveMail",
    fill(form, { saved, ownServer, ...values }) {
      for (const field of ["sender", "password", "receivers", "server", "port"]) {
        form[field].value = values[field] || "";
        form[field].placeholder = saved.includes(field) && !values[field] ? SAVED : form[field].dataset.example || "";
      }
      form.password.placeholder = saved.includes("password") ? SAVED : "";
      $("mail-reset").hidden = !ownServer;
      $("mail-server").open = ownServer;
      $("mail-test").disabled = !["sender", "password", "receivers"].every((field) => saved.includes(field));
    },
    read: (form) => Object.fromEntries(["sender", "password", "receivers", "server", "port"].map((field) => [field, form[field].value])),
  },
  schedule: {
    action: "saveSchedule",
    fill(form, { hours, reportDay, reportHour }) {
      choose(hours);
      form.reportDay.value = reportDay;
      form.reportHour.value = reportHour;
    },
    read: (form) => ({ hours: chosen(), reportDay: Number(form.reportDay.value), reportHour: Number(form.reportHour.value) }),
  },
  options: {
    action: "saveOptions",
    fill(form, { values, hidden }) {
      for (const [name, value] of Object.entries(values)) {
        if (form[name].type === "checkbox") form[name].checked = value === "true";
        else form[name].value = value;
      }
      $("options-hidden").hidden = !hidden.length;
      $("options-hidden").textContent = `有 ${hidden.length} 项是以前在旧配置网页里存的，GitHub 不允许读出来，这里显示的是默认值。点“保存”后以这里为准。`;
    },
    read: (form) => Object.fromEntries([...form.querySelectorAll("[name]")].map((field) => [field.name, field.type === "checkbox" ? String(field.checked) : field.value])),
  },
};

function show(name, part) {
  const form = $(`${name}-form`);
  form.hidden = Boolean(part.problem);
  form.classList.remove("edited");
  if (part.problem) return showProblem($(`${name}-note`), part, openCloud);
  return FORMS[name].fill(form, part);
}

export async function openCloud() {
  for (const name of Object.keys(FORMS)) {
    $(`${name}-form`).hidden = true;
    say(`${name}-note`, "", "正在读取…");
  }
  const answer = await send("cloud");
  for (const name of Object.keys(FORMS)) {
    say(`${name}-note`, "", "");
    show(name, answer.problem ? answer : answer[name]);
  }
}

/** Sends one form's changes; the other forms keep what was typed there. */
async function save(name, action, input, done) {
  const note = `${name}-note`;
  const buttons = $(`${name}-form`).querySelectorAll("button");
  for (const button of buttons) button.disabled = true;
  say(note, "", "正在保存…");
  const answer = await send(action, { input });
  for (const button of buttons) button.disabled = false;
  if (answer.problem) return showProblem($(note), answer);
  say(note, "good", done);
  return show(name, answer[name]);
}

for (const [name, { action, read }] of Object.entries(FORMS)) {
  const form = $(`${name}-form`);
  form.addEventListener("input", () => form.classList.add("edited"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    save(name, action, read(form), "已保存。");
  });
}

// ----------------------------------------------------------------- check times
const boxes = () => [...$("hours").querySelectorAll("input")];
const chosen = () => boxes().filter((box) => box.checked).map((box) => Number(box.value));

function choose(hours) {
  for (const box of boxes()) box.checked = hours.includes(Number(box.value));
  count();
}

function count() {
  const { length } = chosen();
  $("hours-count").textContent = `每天检查 ${length} 次。${length > 12 ? "私有仓库的 GitHub Actions 每月有免费时长限制，检查太密可能不够用。" : ""}`;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
$("hours").append(...HOURS.map((hour) => el("label", {}, el("input", { type: "checkbox", value: String(hour) }), `${two(hour)}`)));
$("hours").addEventListener("change", count);
for (const button of document.querySelectorAll("[data-every]")) {
  button.addEventListener("click", () => choose(HOURS.filter((hour) => hour % Number(button.dataset.every) === 0)));
}
$("schedule-form").reportDay.append(...[1, 2, 3, 4, 5, 6, 0].map((day) => el("option", { value: String(day) }, DAYS[day])));
$("schedule-form").reportHour.append(...HOURS.map((hour) => el("option", { value: String(hour) }, `${two(hour)} 点`)));

// --------------------------------------------------------------------- buttons
$("cloud-run").addEventListener("click", () => start("normal", $("cloud-run"), "cloud-note", "已经开始，一般几分钟出结果。有变化会照常发邮件。"));
$("mail-test").addEventListener("click", () => {
  if ($("mail-form").classList.contains("edited")) return showProblem($("mail-note"), { problem: "刚填的内容还没有保存。请先保存，再发测试邮件" });
  return start("test", $("mail-test"), "mail-note", "GitHub 正在发送，一两分钟后看收件箱，也看看垃圾邮件。");
});
$("mail-reset").addEventListener("click", () => save("mail", "resetServer", {}, "已改回按发件邮箱自动判断。"));
