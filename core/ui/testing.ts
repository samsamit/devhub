// For tests only: drive core/ui's shadcn Select the way a person does. The
// test DOM has no pointer capture, so the Select opens from the keyboard.

import { fireEvent, screen, within } from "@testing-library/react";

const triggerOf = (select: string | HTMLElement): HTMLElement =>
  typeof select === "string" ? screen.getByRole("combobox", { name: select }) : select;

/** Opens the Select (its trigger, or the trigger's accessible name) and returns its list. */
export function openSelect(select: string | HTMLElement): HTMLElement {
  fireEvent.keyDown(triggerOf(select), { key: "Enter" });
  return screen.getByRole("listbox");
}

/** Picks the option named `option` in the Select. */
export function pickOption(select: string | HTMLElement, option: string): void {
  const list = openSelect(select);
  fireEvent.click(within(list).getByRole("option", { name: option }));
}

/** The Select's option names, in order; it is closed again after. */
export function optionsOf(select: string | HTMLElement): string[] {
  const list = openSelect(select);
  const names = within(list)
    .getAllByRole("option")
    .map((o) => o.textContent ?? "");
  fireEvent.keyDown(list, { key: "Escape" });
  return names;
}
