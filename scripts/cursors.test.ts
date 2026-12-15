import { describe, expect, it } from "vite-plus/test";
import { cursorProblems, type Seen } from "./cursors.ts";

const seen = (over: Partial<Seen>): Seen => ({
  name: "x",
  tag: "div",
  role: null,
  type: null,
  href: false,
  labelFor: false,
  editable: false,
  disabled: false,
  inControl: false,
  cursor: "auto",
  ...over,
});

describe("cursorProblems", () => {
  it("wants a pointer on buttons, links and every clickable role", () => {
    const controls = [
      seen({ tag: "button" }),
      seen({ tag: "a", href: true }),
      seen({ tag: "summary" }),
      seen({ tag: "select" }),
      seen({ tag: "label", labelFor: true }),
      seen({ tag: "input", type: "checkbox" }),
      ...["button", "tab", "menuitem", "option", "switch", "checkbox", "radio", "slider"].map(
        (role) => seen({ role }),
      ),
    ];
    expect(cursorProblems(controls.map((c) => ({ ...c, cursor: "pointer" })))).toEqual([]);
    expect(cursorProblems(controls.map((c) => ({ ...c, cursor: "default" })))).toHaveLength(
      controls.length,
    );
  });

  it("names the element and the cursor it showed", () => {
    expect(cursorProblems([seen({ name: "button.Send", tag: "button" })])).toEqual([
      'button.Send shows "auto", wants pointer',
    ]);
  });

  it("takes grab on a control that drags", () => {
    expect(cursorProblems([seen({ role: "button", cursor: "grab" })])).toEqual([]);
  });

  it("wants text on inputs, text areas and editable text", () => {
    const fields = [
      seen({ tag: "input" }),
      seen({ tag: "input", type: "search", role: "combobox" }),
      seen({ tag: "textarea" }),
      seen({ editable: true }),
    ];
    expect(cursorProblems(fields.map((f) => ({ ...f, cursor: "text" })))).toEqual([]);
    expect(cursorProblems(fields.map((f) => ({ ...f, cursor: "pointer" })))).toHaveLength(4);
  });

  it("wants not-allowed or default on a disabled control, never a pointer", () => {
    expect(
      cursorProblems([
        seen({ tag: "button", disabled: true, cursor: "not-allowed" }),
        seen({ role: "menuitem", disabled: true, cursor: "default" }),
        seen({ tag: "textarea", disabled: true, cursor: "not-allowed" }),
      ]),
    ).toEqual([]);
    expect(cursorProblems([seen({ tag: "button", disabled: true, cursor: "pointer" })])).toEqual([
      'x shows "pointer", wants not-allowed or default',
    ]);
  });

  it("wants a resize cursor on a splitter", () => {
    expect(
      cursorProblems([
        seen({ role: "separator", focusable: true, cursor: "col-resize" }),
        seen({ role: "separator", focusable: true, cursor: "ns-resize" }),
      ]),
    ).toEqual([]);
    expect(
      cursorProblems([seen({ role: "separator", focusable: true, cursor: "auto" })]),
    ).toHaveLength(1);
  });

  it("leaves a static separator (a menu's line) alone: only a focusable one is a splitter", () => {
    expect(cursorProblems([seen({ role: "separator", cursor: "auto" })])).toEqual([]);
    expect(cursorProblems([seen({ role: "separator", cursor: "pointer" })])).toHaveLength(1);
  });

  it("flags a pointer on something that isn't a control nor inside one", () => {
    expect(cursorProblems([seen({ name: "div.card", cursor: "pointer" })])).toEqual([
      'div.card shows "pointer" but is not a control: make it a button or give it a role',
    ]);
    expect(cursorProblems([seen({ tag: "span", inControl: true, cursor: "pointer" })])).toEqual([]);
    expect(cursorProblems([seen({ tag: "p", cursor: "auto" })])).toEqual([]);
  });

  it("takes a label that wraps its input as a control", () => {
    expect(cursorProblems([seen({ tag: "label", labelFor: true, cursor: "pointer" })])).toEqual([]);
  });

  it("leaves date and time fields and editable text on the browser's own cursor", () => {
    expect(
      cursorProblems([
        seen({ tag: "input", type: "date", cursor: "default" }),
        seen({ tag: "input", type: "time", cursor: "default" }),
        seen({ editable: true, cursor: "auto" }),
      ]),
    ).toEqual([]);
  });

  it("names only the outermost of a run that inherits a stray pointer", () => {
    expect(
      cursorProblems([
        seen({ name: "div.card", cursor: "pointer" }),
        seen({ name: "span", cursor: "pointer", inherited: true }),
      ]),
    ).toHaveLength(1);
  });

  it("leaves pick mode's crosshair alone", () => {
    expect(cursorProblems([seen({ tag: "button", cursor: "crosshair" })])).toEqual([]);
  });
});
