/**
 * Runs inside the submission site, so it must not use anything from outside
 * itself. "look" describes the page; "signIn" and "openAuthor" press a button.
 * Both leave a mark on the page they pressed it on: as long as the mark is
 * there, the next page has not arrived.
 */
export function portalPage(action, email, password) {
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const shown = (node) => node.getClientRects().length > 0;
  const say = (node) => (node.innerText || node.value || "").replace(/\s+/g, " ").trim();
  const body = document.body?.innerText || "";
  const secret = all("input[type=password]").find(shown);

  const authorLink = () => {
    const links = all("a").filter((link) => shown(link) && /author/i.test(say(link)) && say(link).length <= 40);
    const usable = links.filter((link) => !/instruction|guideline|help|portal|resource|information|forms/i.test(say(link)));
    return usable.find((link) => /^author$/i.test(say(link))) || usable.find((link) => /^author/i.test(say(link))) || usable[0];
  };
  const mark = (name) => (document.documentElement.dataset.manuscriptStatus = name);

  if (action === "look") {
    const blocked =
      /just a moment|attention required|checking your browser|please wait|verifying you are human|请稍候/i.test(document.title) ||
      Boolean(document.querySelector("#challenge-form, #challenge-running, #cf-challenge-running, input[name=cf-turnstile-response], iframe[src*='challenges.cloudflare.com']")) ||
      (body.length < 2000 && /just a moment|checking your browser|verifying you are human|enable javascript and cookies/i.test(body));
    const text = (cell) => cell.innerText || "";
    const headers = new Map();
    const headersOf = (table) => {
      if (!table) return [];
      if (!headers.has(table)) headers.set(table, all("tr", table).filter((row) => row.querySelector(":scope > th")).map((row) => all("th", row).map((cell) => text(cell).replace(/\s+/g, " ").trim())));
      return headers.get(table);
    };
    return {
      ready: document.readyState === "complete",
      mark: document.documentElement.dataset.manuscriptStatus || "",
      blocked: blocked && !secret,
      login: Boolean(secret),
      author: Boolean(!secret && authorLink()),
      empty: /no manuscript|no submission|no items|nothing to display|no records/i.test(body),
      rows: secret || blocked ? [] : all("table tr").filter((row) => row.querySelector(":scope > td")).map((row) => {
        const cells = all("td", row);
        return {
          cells: cells.map(text),
          labels: cells.map((cell) => ["data-label", "aria-label", "headers"].map((name) => cell.getAttribute(name) || "").join(" ").trim()),
          headers: headersOf(row.closest("table")),
        };
      }),
    };
  }

  if (action === "signIn") {
    // Checked here and not outside: the page may have changed in between.
    if (location.protocol !== "https:" || !/(^|\.)manuscriptcentral\.com$/.test(location.hostname) || !secret) return false;
    const fields = all("input").filter((field) => shown(field) && /^(text|email|)$/.test(field.getAttribute("type") || ""));
    const before = fields.filter((field) => field.compareDocumentPosition(secret) & Node.DOCUMENT_POSITION_FOLLOWING);
    const user = before.find((field) => /user|login|email/i.test(`${field.id} ${field.name}`)) || before.at(-1);
    if (!user) return false;
    const write = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    for (const [field, value] of [[user, email], [secret, password]]) {
      write.call(field, value);
      for (const event of ["input", "change"]) field.dispatchEvent(new Event(event, { bubbles: true }));
    }
    const buttons = all("button, a, input[type=submit], input[type=button]").filter(shown);
    const button =
      buttons.find((node) => /^(log ?in|sign ?in)$/i.test(say(node))) ||
      buttons.find((node) => /log ?in/i.test(`${node.id} ${node.name || ""}`)) ||
      (secret.form && all("button[type=submit], input[type=submit]", secret.form).find(shown));
    mark("signIn");
    if (button) button.click();
    else if (secret.form) secret.form.requestSubmit();
    else return false;
    return true;
  }

  if (action === "openAuthor") {
    const link = authorLink();
    if (!link) return false;
    mark("openAuthor");
    link.click();
    return true;
  }
  return null;
}
