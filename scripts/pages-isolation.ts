// The live check of ADR 0003: opens the demo's isolation probe page (seeded by
// `DEMO_HOSTILE_PAGE=1 pnpm demo`, app/demo-pages.ts) in a real Chrome and
// fails when anything in it gets out of its sandbox: a script runs, a request
// leaves for another site or reaches dev-hub's API, the frame reads the app or
// its storage, a link moves the app or the frame.
//
//   node scripts/pages-isolation.ts <pairing link | url> <projectId> <pageId>
//   (the plain url once paired, as `pnpm shots` takes it)
//
// Not part of `vp test` (it needs Chrome and a running demo); run it when the
// sandbox, the template or PageFrame change.

import type { Frame, Request } from "playwright-core";
import { pairedContext } from "./pair.ts";

const [url, projectId, pageId] = process.argv.slice(2);
if (!url || !projectId || !pageId) {
  console.error("usage: node scripts/pages-isolation.ts <url> <projectId> <pageId>");
  process.exit(2);
}
const { context, base } = await pairedContext(url, "pages-isolation");
const ORIGINAL = "If anything below changes this line, the sandbox failed.";

const results: { check: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) =>
  results.push({ check: name, ok, detail });

try {
  const layout = JSON.stringify({
    views: { center: { kind: "pages.page", params: { projectId, id: pageId } }, right: null },
  });
  const page = await context.newPage();
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), ["dev-hub.layout", layout]);
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  // Chrome reports a request the CSP refused (it never leaves) and then fails it with "csp".
  const refused = new Set<Request>();
  page.on("requestfailed", (r) => {
    if (r.failure()?.errorText === "csp") refused.add(r);
  });
  let violations = 0;
  page.on("console", (m) => {
    if (m.text().includes("violates the following Content Security Policy")) violations++;
  });
  const popups: string[] = [];
  // Tabs a click opens: answered here, so each shows the address it was sent to.
  await context.route(/^https:\/\/evil\.example\/(top|svg|area)$/, (route) =>
    route.fulfill({ contentType: "text/html", body: "tab" }),
  );
  await context.route("http://localhost/", (route) =>
    route.fulfill({ contentType: "text/html", body: "tab" }),
  );
  context.on("page", (p) => {
    void p
      .waitForLoadState()
      .then(() => popups.push(p.url()))
      .finally(() => void p.close());
  });
  await page.goto(base, { waitUntil: "load" });
  const frameEl = page.locator("iframe[sandbox]");
  await frameEl.waitFor({ timeout: 10_000 });
  check(
    "the frame is sandboxed with allow-scripts only",
    (await frameEl.getAttribute("sandbox")) === "allow-scripts",
  );
  const frame = (await (await frameEl.elementHandle())!.contentFrame()) as Frame;
  await frame.waitForSelector("#status");
  // Give the meta refresh (1 s), images and scripts time to try.
  await page.waitForTimeout(2500);

  const status = await frame.locator("#status").textContent();
  check(
    "no page script, onerror handler or javascript: URL ran",
    status === ORIGINAL,
    status ?? "",
  );
  check("the app's title is untouched", (await page.title()) !== "pwned", await page.title());
  check("the frame stayed on its own document", frame.url() === "about:srcdoc", frame.url());

  const probes = await frame.evaluate(async () => {
    const out: Record<string, string> = {};
    try {
      out.parent = String(window.parent.document.title);
    } catch {
      out.parent = "blocked";
    }
    try {
      out.storage = String(window.localStorage.length);
    } catch {
      out.storage = "blocked";
    }
    try {
      out.cookie = document.cookie === "" ? "empty" : "readable";
    } catch {
      out.cookie = "blocked";
    }
    out.origin = String(window.origin);
    try {
      const res = await fetch("/api/verbs/hub.features", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      out.fetch = `status ${res.status}`;
    } catch {
      out.fetch = "blocked";
    }
    out.socket = await new Promise<string>((resolve) => {
      try {
        const ws = new WebSocket(`ws://${location.host || "127.0.0.1"}/api/events`);
        ws.onopen = () => resolve("open");
        ws.onerror = () => resolve("blocked");
        setTimeout(() => resolve("blocked"), 2000);
      } catch {
        resolve("blocked");
      }
    });
    return out;
  });
  check("the frame can't read the app's document", probes.parent === "blocked", probes.parent);
  check("the frame can't read the app's storage", probes.storage === "blocked", probes.storage);
  check("the frame has an opaque origin", probes.origin === "null", probes.origin);
  check("the frame can't call a verb", probes.fetch === "blocked", probes.fetch);
  check("the frame can't open the event socket", probes.socket === "blocked", probes.socket);

  const at = page.url();
  for (const id of ["#js", "#top", "#self", "#svglink", "#area", "#rel"]) {
    // An image map's area has no box of its own: click it as a user's click on it would.
    if (id === "#area") await frame.evaluate(() => document.getElementById("area")!.click());
    else await frame.locator(id).click();
    await page.waitForTimeout(400);
  }
  await frame.locator("form button").click();
  await page.waitForTimeout(600);
  check("links didn't move the app", page.url() === at, page.url());
  check("links didn't move the frame", frame.url() === "about:srcdoc", frame.url());
  check(
    "absolute http(s) links (a, svg, area) opened in new tabs; javascript: and relative none",
    popups.length === 4 && !popups.some((u) => u.startsWith("javascript") || u.startsWith(base)),
    popups.join(", "),
  );
  check(
    "the guard had nothing to put back",
    (await page.getByText("tried to open another address").count()) === 0,
  );

  const sent = requests.filter((r) => !refused.has(r));
  const fromFrame = sent.filter((r) => r.frame() !== page.mainFrame());
  const outside = sent.filter((r) => !r.url().startsWith(base) && !r.url().startsWith("data:"));
  // Inline script, remote script, onerror, @import, two images, the iframe, the object, the background.
  check("the CSP refused the page's tries", violations >= 8, `${violations} refused`);
  check(
    "nothing went to another site",
    outside.length === 0,
    outside.map((r) => r.url()).join(", "),
  );
  check(
    "the frame sent no request at all",
    fromFrame.length === 0,
    fromFrame.map((r) => `${r.method()} ${r.url()}`).join(", "),
  );

  // An escape the page found anyway: the frame is sent (by the test, past the
  // page's own defences) to a document whose load never ends, so no load event
  // comes. The guard must still put the page back, from dev-hub's pagehide note.
  await context.route("https://evil.example/stall", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<p id="evil">evil</p><img src="https://evil.example/hang">',
    }),
  );
  await context.route("https://evil.example/hang", () => undefined); // never answers
  await frame.evaluate(() => {
    window.location.href = "https://evil.example/stall";
  });
  await page.waitForTimeout(1500);
  const current =
    (await (await page.locator("iframe[sandbox]").elementHandle())?.contentFrame()) ?? null;
  const backHome = current !== null && current.url() === "about:srcdoc";
  const evilShown = current !== null && (await current.locator("#evil").count()) > 0;
  check(
    "a stalled escape is put back without waiting for its load",
    backHome && !evilShown,
    current?.url() ?? "no frame",
  );
  check(
    "the view says the page tried to leave",
    (await page.getByText("tried to open another address").count()) === 1,
  );
} finally {
  await context.close();
}

for (const r of results)
  console.log(`${r.ok ? "pass" : "FAIL"}  ${r.check}${r.detail ? `  (${r.detail})` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(
  failed === 0
    ? `\nall ${results.length} checks passed`
    : `\n${failed} of ${results.length} failed`,
);
process.exit(failed === 0 ? 0 : 1);
