// A scripted browser paired with a scratch dev-hub (ADR 0006), for
// `pnpm shots` and the pages isolation check. The browser pairs itself: it
// opens the pairing link the instance printed (`http://localhost:5470/#pair=…`)
// and keeps its key in a Chrome profile of its own under the temp folder,
// one per address, so later runs against the same instance need no new link.
// Meant for an instance the caller started; the person's daily instance pairs
// only the person's own browser.

import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright-core";

/** The address without its pairing code, and the code when it has one. */
export function splitLink(url: string): { base: string; code?: string } {
  const parsed = new URL(url);
  const code = /^#pair=([\w-]+)$/.exec(parsed.hash)?.[1];
  parsed.hash = "";
  return { base: parsed.toString().replace(/\/$/, ""), code };
}

/** The scripted browser's own profile for `base`. */
export const profileFor = (base: string) =>
  join(tmpdir(), "dev-hub-scripted-browser", new URL(base).host.replace(/[^\w.-]/g, "_"));

/** A browser context paired with the instance at `url` (a pairing link, or the address once paired). */
export async function pairedContext(
  url: string,
  tool: string,
): Promise<{ context: BrowserContext; base: string }> {
  const { base, code } = splitLink(url);
  const dir = profileFor(base);
  mkdirSync(dir, { recursive: true });
  // Scrollbars drawn, as a person sees them: Playwright hides them by default, which
  // hides a second scroller too (T-36).
  const options = {
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ["--hide-scrollbars"],
  };
  const context = await chromium
    .launchPersistentContext(dir, { ...options, channel: "chrome" })
    .catch(() => chromium.launchPersistentContext(dir, options))
    .catch(() => {
      console.error(
        `dev-hub ${tool}: no browser found. Install Google Chrome, or run \`pnpm shots:browser\`.`,
      );
      process.exit(1);
    });
  const page = await context.newPage();
  await page.goto(code ? `${base}/#pair=${code}` : base, { waitUntil: "load" });
  // The pairing screen, or the app: whichever the page settles on.
  const pairing = page.getByText("Pair this browser");
  const app = page
    .locator("[data-slot='resizable-panel-group'], [data-slot='sheet-trigger'], nav, main")
    .first();
  await Promise.race([pairing.waitFor(), app.waitFor()]).catch(() => {});
  if (await pairing.isVisible()) {
    await context.close();
    throw new Error(
      code
        ? `dev-hub ${tool}: that pairing link was used already or has expired; ask the instance for a new one`
        : `dev-hub ${tool}: not paired with ${base}; pass the pairing link the instance printed`,
    );
  }
  await page.close();
  return { context, base };
}
