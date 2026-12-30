// Screenshots of dev-hub views for UI checks and design reviews: each view at
// 1280×800 and 420×800, in light and dark, saved as PNG files.
//
//   pnpm shots <url> <folder> <view>...
//
// <url> is the pairing link the instance printed (`http://localhost:5470/#pair=…`,
// ADR 0006) the first time; the scripted browser keeps its key in a profile of
// its own (scripts/pair.ts), so later runs take the plain address.
//
// A view is one of:
//   home                     the app as it opens with no saved layout
//   kind[:k=v,k=v]           a shell view in the center pane, e.g. `projects`,
//                            `lead`, `harness`, `session:id=<id>` (ids from
//                            `node cli/main.ts sessions.list`)
//   center+right             two shell views, e.g. `lead+session:id=<id>`
//   settings[:page]          Settings, open on a page by its id, e.g.
//                            `settings:hub.features`, `settings:hub.projects`,
//                            `settings:schedules`, `settings:lead`,
//                            `settings:sessions.account`; without a page, as
//                            the gear opens it (on a phone: the page list);
//                            `>name` steps after it click the buttons (or switches) of those
//                            names in Settings, in order, e.g.
//                            `settings:hub.projects>Settings for billing-api>Ticket card`
//   view>name...             any other view, then the tabs or buttons of those
//                            names, e.g. `ticket:id=<id>>Pull request`
//
// The app has no routes: its panes come from the layout saved in
// localStorage, which each shot sets before the page loads. SHOTS_STORAGE, a
// JSON object of more localStorage entries, is set too, e.g. the sidebar's
// one-project mode:
//   SHOTS_STORAGE='{"dev-hub.sidebar.projects":"{\"mode\":\"one\"}"}' pnpm shots …
//
// Every shot also checks that the page itself can't scroll (T-11): each view at
// its shot sizes and at CHECK_SIZES (measured, not saved). A shot where
// `document.scrollingElement` is larger than the window is listed and the
// command exits with 1, after saving every shot.
//
// It also checks that the sidebar scrolls in one place only (T-30): at the same
// sizes, a shot whose sidebar has more than one element that can scroll down
// (its tree, and the box around the whole panel, say) is listed the same way.
// Seed enough to overflow it first (`pnpm demo` does).
//
// And that no pane or open dialog scrolls one box inside another (T-36): with
// classic scrollbars drawn (CLASSIC_SCROLLBARS, and Playwright's --hide-scrollbars
// off in scripts/pair.ts; saved shots show them too), a pane where an element
// that scrolls down sits in another, or a view taller than its pane with nothing
// scrolling it, is listed. Regions side by side may each scroll, and so may a
// sticky one (a PR's file tree) that stays beside the content it sits in.
//
// And that every element shows the right cursor (T-31, scripts/cursors.ts): at
// the first width in light, a control without a pointer, a text field without
// the text cursor or a pointer on something that isn't a control is listed.
//
// Light and dark come from the browser's colour scheme, which the app follows
// with the `dark` class on <html>. Playwright drives the system Chrome; without
// one, run `pnpm shots:browser` once to download Playwright's Chromium.
//
// Example, against `pnpm demo`:
//   pnpm shots 'http://localhost:5470/#pair=…' /tmp/shots home lead harness settings settings:schedules

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { collectCursors, cursorProblems } from "./cursors.ts";
import { pairedContext } from "./pair.ts";

const WIDTHS = [1280, 420];
/** A taller window (SHOTS_HEIGHT) shows a long page whole, e.g. a form with its results below. */
const HEIGHT = Number(process.env.SHOTS_HEIGHT ?? 800);
const SCHEMES = ["light", "dark"] as const;
const LAYOUT_KEY = "dev-hub.layout"; // core/client/layout.ts
const SETTLE_MS = 500;
/** More window sizes the root-scroll check runs at, without a shot: a laptop's half-screen and a large screen. */
const CHECK_SIZES = [
  { width: 900, height: 600 },
  { width: 1600, height: 1000 },
] as const;
const LOADED_MS = 5000; // the longest wait for skeletons to go

type ViewRef = { kind: string; params: Record<string, string> };

/** `kind:k=v,k=v` as a shell view reference. */
function parseRef(text: string): ViewRef {
  const [kind = "", rest] = text.split(/:(.*)/s);
  const params: Record<string, string> = {};
  for (const pair of rest ? rest.split(",") : []) {
    const [k, v = ""] = pair.split(/=(.*)/s);
    if (k) params[k] = v;
  }
  return { kind, params };
}

/** The Settings page a view names: its id, "" for Settings as the gear opens it, null for any other view. */
export function settingsPageOf(view: string): string | null {
  const [head = ""] = view.split(">");
  const [, page] = /^settings(?::([\w.-]+))?$/.exec(head) ?? [];
  return head === "settings" ? "" : (page ?? null);
}

/** The buttons or tabs a view clicks once open (its `>name` steps), in order. */
export const settingsStepsOf = (view: string): string[] => view.split(">").slice(1);

/** The layout to save before the page loads (null: none), or throws for a bad view. */
export function layoutFor(view: string): string | null {
  const [base = ""] = view.split(">");
  if (base === "home" || settingsPageOf(view) !== null) return null;
  const parts = base.split("+");
  if (parts.length > 2 || parts.some((p) => !/^[\w.-]+(:|$)/.test(p))) {
    throw new Error(`"${view}" is not a view: use home, kind[:k=v,...] or center+right`);
  }
  const [center, right] = parts.map(parseRef);
  return JSON.stringify({ views: { center: center ?? null, right: right ?? null } });
}

/** A file-name-safe name for a view. */
export function slug(view: string): string {
  return view.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "root";
}

type ScrollBox = {
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
};

/** How far the page itself scrolls in each direction, in px; null when it can't (T-11). */
export function pageOverflow(box: ScrollBox): { x: number; y: number } | null {
  const x = Math.max(0, box.scrollWidth - box.clientWidth);
  const y = Math.max(0, box.scrollHeight - box.clientHeight);
  return x || y ? { x, y } : null;
}

/** A box that may scroll down: its `overflow-y` and its sizes. */
type ScrollerBox = { name: string; overflowY: string; scrollHeight: number; clientHeight: number };

/** The boxes that scroll down, by name: `overflow-y` auto or scroll, with more content than height. */
export function scrollingBoxes(boxes: ScrollerBox[]): string[] {
  return boxes
    .filter((b) => /^(auto|scroll)$/.test(b.overflowY) && b.scrollHeight > b.clientHeight + 1)
    .map((b) => b.name);
}

/**
 * A box in a pane that may scroll down, with the boxes of the same pane it sits
 * inside. `capped`: a max-height under half the pane's (or dialog's) height, a
 * piece of content that scrolls in place (a long code block, a diff), not a region.
 * `sticky`: a box that stays put while the page scrolls past it, capped at the pane's
 * height (a PR's file tree): a region beside the page's content even though it sits in
 * the page's scroller. A box scrolling inside it is still one scroller inside another.
 */
type PaneBox = ScrollerBox & { tag: string; capped: boolean; sticky: boolean; inside: number[] };

/**
 * What breaks a pane's scroll rule (T-36): a scroller inside another (two
 * scrollbars side by side at one edge, the frame's and the view's), or the
 * pane's view box cut off below with nothing to scroll it (`clipped`, its
 * content past its height in px). Regions side by side may each scroll (the
 * board's columns, Settings' list and page). A text field scrolling its own
 * text, a capped box, or a sticky region, is not a scroller of the view. And a
 * dialog wider than its own box (`sideways`, in px: T-121's Hire, whose long line
 * pushed its buttons out of sight); a wide piece inside scrolls in a box of its own.
 */
export function paneScrollProblems(boxes: PaneBox[], clipped: number, sideways = 0): string[] {
  const scrolls = (b: PaneBox) =>
    b.tag !== "textarea" && !b.capped && scrollingBoxes([b]).length === 1;
  const scrolling = boxes.flatMap((b, i) => (scrolls(b) ? [i] : []));
  const problems: string[] = [];
  for (const i of scrolling) {
    if (boxes[i]!.sticky) continue;
    const outer = boxes[i]!.inside.find((j) => scrolling.includes(j));
    if (outer !== undefined) {
      problems.push(`${boxes[i]!.name} scrolls inside ${boxes[outer]!.name}`);
    }
  }
  if (clipped > 1) {
    problems.push(`the view is ${clipped}px taller than its pane and nothing scrolls it`);
  }
  if (sideways > 1) problems.push(`it is ${sideways}px wider than its box and scrolls sideways`);
  return problems;
}

/** Each pane's and open dialog's boxes, and how far a pane's view overflows its box (T-36). */
const measurePanes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-pane], [role=dialog], [role=alertdialog]")].map((pane) => {
      const all = [pane, ...pane.querySelectorAll("*")];
      const index = new Map(all.map((el, i) => [el, i]));
      const boxes = all.map((el) => {
        const data = [...el.attributes]
          .filter((a) => a.name.startsWith("data-"))
          .map((a) => a.name);
        const inside: number[] = [];
        for (let up = el.parentElement; up && index.has(up); up = up.parentElement) {
          inside.push(index.get(up)!);
        }
        return {
          name: `${el.tagName.toLowerCase()}${data.length ? `[${data.join("][")}]` : ""}.${el.getAttribute("class") ?? ""}`.slice(
            0,
            120,
          ),
          tag: el.tagName.toLowerCase(),
          capped: parseFloat(getComputedStyle(el).maxHeight) < pane.clientHeight / 2,
          sticky:
            getComputedStyle(el).position === "sticky" &&
            parseFloat(getComputedStyle(el).maxHeight) <= pane.clientHeight,
          overflowY: getComputedStyle(el).overflowY,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          inside,
        };
      });
      // The view's own root against its box: absolute boxes (sr-only labels) don't count.
      const box = pane.querySelector("[data-pane-view]");
      const root = box?.firstElementChild;
      // A root that scrolls itself holds its overflow; any other root shows all of it.
      const rootScrolls = root && /^(auto|scroll)$/.test(getComputedStyle(root).overflowY);
      const clipped =
        box && root
          ? Math.round(
              Math.max(root.getBoundingClientRect().height, rootScrolls ? 0 : root.scrollHeight) -
                box.clientHeight,
            )
          : 0;
      const name = pane.getAttribute("data-pane");
      // A dialog that can scroll sideways holds what it shows within its width. One that clips
      // (overflow hidden: Settings, Needs you's deck with its offset back cards) can't scroll.
      const sideways =
        !name && /^(auto|scroll)$/.test(getComputedStyle(pane).overflowX)
          ? pane.scrollWidth - pane.clientWidth
          : 0;
      return { pane: name ? `${name} pane` : "dialog", boxes, clipped, sideways };
    }),
  );

/**
 * Scrollbars that take room, as Firefox and macOS's "always show scrollbars"
 * draw them: overlay scrollbars hide a second scroller, classic ones show it.
 */
const CLASSIC_SCROLLBARS = [
  // Chrome draws ::-webkit-scrollbar only while the standard properties are auto.
  "*{scrollbar-width:auto!important;scrollbar-color:auto!important}",
  "::-webkit-scrollbar{width:15px;height:15px;background:#8882}",
  "::-webkit-scrollbar-thumb{background:#888a;border:3px solid transparent;background-clip:padding-box;border-radius:8px}",
].join("");

/** Every box in the sidebar's panel (the left panel, or the phone's sheet) with its scroll sizes. */
const measureSidebar = (page: Page): Promise<ScrollerBox[]> =>
  page.evaluate(() => {
    const nav = document.querySelector("[data-shell-sidebar]");
    const panel = nav?.closest("[data-slot='resizable-panel'], [data-slot='sheet-content']");
    if (!panel) return [];
    return [panel, ...panel.querySelectorAll("*")].map((el) => {
      const data = [...el.attributes].filter((a) => a.name.startsWith("data-")).map((a) => a.name);
      return {
        name: `${el.tagName.toLowerCase()}${data.length ? `[${data.join("][")}]` : ""}.${el.getAttribute("class") ?? ""}`.slice(
          0,
          120,
        ),
        overflowY: getComputedStyle(el).overflowY,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    });
  });

const measurePage = (page: Page): Promise<ScrollBox> =>
  page.evaluate(() => {
    const { scrollWidth, scrollHeight, clientWidth, clientHeight } = document.scrollingElement!;
    return { scrollWidth, scrollHeight, clientWidth, clientHeight };
  });

/** Opens Settings as a person would: the gear (in the sidebar's sheet on a phone), then the page's entry. */
async function openSettingsPage(page: Page, id: string) {
  const menu = page.getByRole("button", { name: "Open sidebar" });
  // Exact: a mention chip ("Settings → Projects → …") in an open chat is a button too.
  const gear = page.getByRole("button", { name: "Settings", exact: true }).first();
  // Wait for one of them: checking before the shell has drawn misses the phone's menu.
  await menu.or(gear).first().waitFor();
  if (await menu.isVisible()) await menu.click();
  await gear.click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.waitFor();
  // On a phone Settings may reopen on the page it showed last: back to the list first.
  const back = dialog.getByRole("button", { name: "All settings" });
  if (id && (await back.isVisible())) await back.click();
  if (id) await dialog.locator(`[data-settings-page="${id}"]`).click();
  await dialog.locator("[data-settings-shown], [data-settings-page]").first().waitFor();
}

async function main(args: string[]) {
  const [url, folder, ...views] = args;
  if (!url || !folder || views.length === 0) {
    console.error(
      "usage: pnpm shots <pairing link | url> <folder> <view>...  (see scripts/shots.ts)",
    );
    process.exit(1);
  }
  const { context, base } = await pairedContext(url, "shots");
  const layouts = views.map(layoutFor);
  const out = resolve(folder);
  mkdirSync(out, { recursive: true });
  const saved: string[] = [];
  const scrolls = new Set<string>();
  const sidebarScrolls = new Set<string>();
  const cursors = new Set<string>();
  const paneScrolls = new Set<string>();
  try {
    for (const [i, view] of views.entries()) {
      const layout = layouts[i]!;
      const runs = [
        ...WIDTHS.flatMap((width) =>
          SCHEMES.map((scheme) => ({ width, height: HEIGHT, scheme, save: true })),
        ),
        ...CHECK_SIZES.map((size) => ({ ...size, scheme: SCHEMES[0], save: false })),
      ];
      for (const { width, height, scheme, save } of runs) {
        // One paired browser for every shot; each page starts with storage of its own
        // making (the pairing key lives in IndexedDB, not here).
        const page = await context.newPage();
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        const extra = Object.entries(
          JSON.parse(process.env.SHOTS_STORAGE ?? "{}") as Record<string, string>,
        );
        if (layout) extra.push([LAYOUT_KEY, layout]);
        // Once per shot page: a reload the app makes itself keeps what it saved.
        await page.addInitScript((entries) => {
          if (sessionStorage.getItem("dev-hub.shots") === "set") return;
          sessionStorage.setItem("dev-hub.shots", "set");
          localStorage.clear();
          for (const [key, value] of entries) localStorage.setItem(key, value);
        }, extra);
        await page.addInitScript((css) => {
          document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = css;
            document.head.append(style);
          });
        }, CLASSIC_SCROLLBARS);
        await page.goto(base, { waitUntil: "load" });
        const settings = settingsPageOf(view);
        if (settings !== null) {
          await openSettingsPage(page, settings);
          const dialog = page.getByRole("dialog", { name: "Settings" });
          for (const name of settingsStepsOf(view)) {
            // A switch too (a trigger's row), so a shot can open what it asks.
            const named = { name, exact: true };
            await dialog
              .getByRole("button", named)
              .or(dialog.getByRole("switch", named))
              .first()
              .click();
          }
        } else {
          for (const name of settingsStepsOf(view)) {
            // A tab's or row's name may end in its count ("Work 2", "Needs you 6"); on a
            // phone a sidebar row is in the sidebar's sheet.
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const named = { name: new RegExp(`^${escaped}(?!\\p{L})`, "u") };
            const target = page.getByRole("tab", named).or(page.getByRole("button", named)).first();
            const shown = await target
              .waitFor({ timeout: LOADED_MS })
              .then(() => target.isVisible())
              .catch(() => false);
            const menu = page.getByRole("button", { name: "Open sidebar" });
            if (!shown && (await menu.isVisible())) await menu.click();
            await target.click({ timeout: LOADED_MS });
          }
        }
        // Data arrives over verbs and the WebSocket: wait for skeletons to go.
        await page
          .locator('[data-slot="skeleton"]')
          .first()
          .waitFor({ state: "detached", timeout: LOADED_MS })
          .catch(() => console.warn(`dev-hub shots: ${view} still loading after ${LOADED_MS} ms`));
        await page.waitForTimeout(SETTLE_MS);
        const overflow = pageOverflow(await measurePage(page));
        if (overflow) {
          scrolls.add(
            `${view} at ${width}×${height}: ${overflow.x}px sideways, ${overflow.y}px down`,
          );
        }
        const scrolling = scrollingBoxes(await measureSidebar(page));
        if (scrolling.length > 1) {
          sidebarScrolls.add(`${view} at ${width}×${height}:\n    ${scrolling.join("\n    ")}`);
        }
        for (const { pane, boxes, clipped, sideways } of await measurePanes(page)) {
          const problems = paneScrollProblems(boxes, clipped, sideways);
          if (problems.length > 0) {
            paneScrolls.add(
              `${view}, ${pane}, at ${width}×${height}:\n    ${problems.join("\n    ")}`,
            );
          }
        }
        if (save && width === WIDTHS[0] && scheme === SCHEMES[0]) {
          for (const problem of cursorProblems(await collectCursors(page))) {
            cursors.add(`${view}: ${problem}`);
          }
        }
        if (save) {
          const file = join(out, `${slug(view)}-${width}-${scheme}.png`);
          await page.screenshot({ path: file });
          saved.push(file);
        }
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
  console.log(saved.join("\n"));
  if (scrolls.size > 0) {
    console.error(`dev-hub shots: the page itself scrolls (T-11):\n  ${[...scrolls].join("\n  ")}`);
  }
  if (sidebarScrolls.size > 0) {
    console.error(
      `dev-hub shots: the sidebar scrolls in more than one place (T-30):\n  ${[...sidebarScrolls].join("\n  ")}`,
    );
  }
  if (paneScrolls.size > 0) {
    console.error(
      `dev-hub shots: a pane scrolls one box inside another, or not at all (T-36):\n  ${[...paneScrolls].join("\n  ")}`,
    );
  }
  if (cursors.size > 0) {
    console.error(
      `dev-hub shots: elements show the wrong cursor (T-31, scripts/cursors.ts):\n  ${[...cursors].join("\n  ")}`,
    );
  }
  if (scrolls.size > 0 || sidebarScrolls.size > 0 || paneScrolls.size > 0 || cursors.size > 0) {
    process.exit(1);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
