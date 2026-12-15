// The cursor check `pnpm shots` runs on every view (T-31): each visible
// element's computed cursor against what it is. A control (a button, a link,
// a clickable role) shows a pointer, a text field the text cursor, a splitter
// a resize cursor, a disabled control not-allowed or default; nothing else
// shows a pointer unless it sits inside a control. The computed cursor is the
// one hovering shows: core/ui sets cursors by element and role, not on :hover.

import type { Page } from "playwright-core";

/** One element as the page shows it. */
export type Seen = {
  /** Tag, plus its label or text, for the report. */
  name: string;
  tag: string;
  role: string | null;
  /** An input's `type`. */
  type: string | null;
  href: boolean;
  /** A label for a field: `for`, or a checkbox or radio inside it. */
  labelFor: boolean;
  /** contenteditable. */
  editable: boolean;
  disabled: boolean;
  /** An ancestor is a control (its children inherit its pointer). */
  inControl: boolean;
  /** Reachable by Tab (a splitter is; a menu's separator line isn't). */
  focusable?: boolean;
  cursor: string;
  /** Its parent shows the same cursor (it only inherits it). */
  inherited?: boolean;
};

const CONTROL_ROLES = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "switch",
  "checkbox",
  "radio",
  "slider",
  "combobox",
  "treeitem",
]);
const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "password", "number", "tel"]);
/** Fields whose cursor the browser picks (Chrome: default), left alone. */
const BROWSER_INPUTS = new Set(["date", "time", "datetime-local", "month", "week"]);
/** Cursors that are always right on a control: dragging it, and pick mode's (T-27). */
const CONTROL_EXTRAS = new Set(["grab", "grabbing", "crosshair", "copy"]);

type Kind = "text" | "editable" | "control" | "splitter" | "browser" | "other";

function kindOf(el: Seen): Kind {
  if (el.tag === "textarea") return "text";
  if (el.editable) return "editable";
  if (el.tag === "input") {
    if (BROWSER_INPUTS.has(el.type ?? "")) return "browser";
    return TEXT_INPUTS.has(el.type ?? "") ? "text" : "control";
  }
  // ARIA: a focusable separator is a splitter; a static one is only a line.
  if (el.role === "separator") return el.focusable ? "splitter" : "other";
  if (
    el.tag === "button" ||
    el.tag === "select" ||
    el.tag === "summary" ||
    (el.tag === "a" && el.href) ||
    (el.tag === "label" && el.labelFor) ||
    (el.role !== null && CONTROL_ROLES.has(el.role))
  )
    return "control";
  return "other";
}

/** What is wrong with each element's cursor, one line each. */
export function cursorProblems(elements: Seen[]): string[] {
  const problems: string[] = [];
  for (const el of elements) {
    const kind = kindOf(el);
    const say = (wants: string) => problems.push(`${el.name} shows "${el.cursor}", wants ${wants}`);
    if (kind === "browser") continue;
    if (kind === "other") {
      if (el.cursor === "pointer" && !el.inControl && !el.inherited)
        problems.push(
          `${el.name} shows "pointer" but is not a control: make it a button or give it a role`,
        );
    } else if (el.disabled) {
      if (el.cursor !== "not-allowed" && el.cursor !== "default") say("not-allowed or default");
    } else if (kind === "splitter") {
      if (!el.cursor.endsWith("-resize")) say("a resize cursor");
    } else if (kind === "editable") {
      // Chrome computes `auto` for contenteditable and shows the text cursor.
      if (el.cursor !== "text" && el.cursor !== "auto") say("text");
    } else if (kind === "text") {
      if (el.cursor !== "text") say("text");
    } else if (el.cursor !== "pointer" && !CONTROL_EXTRAS.has(el.cursor)) {
      say("pointer");
    }
  }
  return problems;
}

/** Every visible element of the page, as `cursorProblems` reads it. */
export const collectCursors = (page: Page): Promise<Seen[]> =>
  page.evaluate(() => {
    const CONTROL =
      'button, a[href], summary, select, label[for], label:has(input[type="checkbox"], input[type="radio"]), input:not([type="hidden"]), [role="button"], [role="link"], [role="tab"], [role^="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role="slider"], [role="combobox"], [role="treeitem"]';
    const out = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.pointerEvents === "none") continue;
      const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
      const tag = el.tagName.toLowerCase();
      out.push({
        name: label
          ? `${tag} "${label}"`
          : `${tag}.${(el.getAttribute("class") ?? "").slice(0, 60)}`,
        tag,
        role: el.getAttribute("role"),
        type: el instanceof HTMLInputElement ? el.type : null,
        href: el.hasAttribute("href"),
        labelFor:
          el.hasAttribute("for") ||
          el.querySelector('input[type="checkbox"], input[type="radio"]') !== null,
        editable: el.isContentEditable && !el.parentElement?.isContentEditable,
        disabled:
          el.matches(":disabled") ||
          el.closest('[aria-disabled="true"], [data-disabled]:not([data-disabled="false"])') !==
            null,
        inControl: el.parentElement?.closest(CONTROL) != null,
        focusable: el.tabIndex >= 0,
        cursor: style.cursor,
        inherited:
          el.parentElement !== null && getComputedStyle(el.parentElement).cursor === style.cursor,
      });
    }
    return out;
  });
