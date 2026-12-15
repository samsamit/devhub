// The shell's own commands (layout and help). Features add theirs through
// `defineFeatureUi({ commands })`; the shell lists these first.
//
// Back and forward take the browser's own ⌘[ ], which means the same here.
// Other shortcuts avoid what browsers and macOS keep for themselves: ⌘N/T/W/Q/L/R,
// ⌘1–9, ⌘⇧[ ], Ctrl+Tab, ⌘⇧3/4/5 and Alt/Option combos (Option types
// characters such as @ and | on Nordic and German Mac layouts). Layout moves
// are two-key sequences that only fire outside text fields.

import {
  closeView,
  focusPane,
  focusedPane,
  layoutStore,
  moveView,
  paneBack,
  paneForward,
  projectsMode,
  toggleSidebar,
  type CommandContext,
  type FeatureCommand,
  type PaneId,
  type SettingsPage,
} from "@dev-hub/core/client";

export const PALETTE_SHORTCUT = "mod+k";
export const SHORTCUTS_SHORTCUT = "?";
export const TOGGLE_SIDEBAR_SHORTCUT = "mod+b";
export const MOVE_VIEW_SHORTCUT = "p m";
export const CLOSE_PANE_SHORTCUT = "p x";
export const REOPEN_RIGHT_SHORTCUT = "p r";
export const BACK_SHORTCUT = "mod+[";
export const FORWARD_SHORTCUT = "mod+]";
/** More keys for the same, outside text fields. */
export const BACK_ALSO = "alt+[";
export const FORWARD_ALSO = "alt+]";

/** Closes a pane's view; focus goes to the center, not its message box, so `p r` can undo it. */
export function closePane(pane: PaneId) {
  closeView(pane);
  focusPane("center", { field: false });
}

/** Brings back what the closed right pane showed last. */
export function reopenRight() {
  paneBack("right");
  focusPane("right");
}

/** What commands see: the active pane (center when the right one is empty) and the views. */
export function commandContext(): CommandContext {
  const { views } = layoutStore.getState();
  const pane = focusedPane();
  return { pane, view: views[pane], views };
}

const other = (ctx: CommandContext) => (ctx.pane === "center" ? "right" : "center");

export function shellCommands(dialogs: {
  openPalette: () => void;
  openShortcuts: () => void;
}): FeatureCommand[] {
  const group = "Layout";
  return [
    {
      id: "shell.palette",
      title: "Command palette",
      group: "General",
      order: 1100,
      keywords: ["search", "find", "run"],
      shortcut: PALETTE_SHORTCUT,
      run: dialogs.openPalette,
    },
    {
      id: "shell.shortcuts",
      title: "Keyboard shortcuts",
      group: "General",
      order: 1100,
      keywords: ["help", "keys", "keyboard"],
      shortcut: SHORTCUTS_SHORTCUT,
      run: dialogs.openShortcuts,
    },
    {
      id: "layout.focusSidebar",
      title: "Focus sidebar",
      group,
      order: 1000,
      keywords: ["go", "navigation", "tree"],
      shortcut: "g s",
      run: () => focusPane("sidebar"),
    },
    {
      id: "layout.oneProject",
      title: "Sidebar: show one project",
      group,
      order: 1000,
      keywords: ["projects", "switch", "tree", "focus"],
      when: () => projectsMode.get().mode === "all",
      run: () => projectsMode.set({ mode: "one" }),
    },
    {
      id: "layout.allProjects",
      title: "Sidebar: show all projects",
      group,
      order: 1000,
      keywords: ["projects", "tree", "every"],
      when: () => projectsMode.get().mode === "one",
      run: () => projectsMode.set({ mode: "all" }),
    },
    {
      id: "layout.focusCenter",
      title: "Focus center pane",
      group,
      order: 1000,
      keywords: ["go", "main"],
      shortcut: "g c",
      when: (ctx) => ctx.views.center !== null,
      run: () => focusPane("center"),
    },
    {
      id: "layout.focusRight",
      title: "Focus right pane",
      group,
      order: 1000,
      keywords: ["go", "side"],
      shortcut: "g r",
      when: (ctx) => ctx.views.right !== null,
      run: () => focusPane("right"),
    },
    {
      id: "layout.toggleSidebar",
      title: "Show or hide sidebar",
      group,
      order: 1000,
      keywords: ["toggle", "collapse"],
      shortcut: TOGGLE_SIDEBAR_SHORTCUT,
      run: () => toggleSidebar(),
    },
    {
      id: "layout.moveView",
      title: "Move view to the other pane",
      group,
      order: 1000,
      keywords: ["swap", "right", "center", "split"],
      shortcut: MOVE_VIEW_SHORTCUT,
      when: (ctx) => ctx.view !== null,
      run: (ctx) => {
        const to = other(ctx);
        moveView(ctx.pane, to);
        focusPane(to);
      },
    },
    {
      id: "layout.closePane",
      title: "Close view",
      group,
      order: 1000,
      keywords: ["pane", "dismiss"],
      shortcut: CLOSE_PANE_SHORTCUT,
      when: (ctx) => ctx.view !== null,
      run: (ctx) => {
        closePane(ctx.pane);
      },
    },
    // The browser's own back and forward (its buttons, a swipe, a mouse's side buttons) do
    // the same (core/client/browser-history.ts).
    {
      id: "layout.paneBack",
      title: "Back in focused pane",
      group,
      order: 1000,
      shortcut: BACK_SHORTCUT,
      also: [BACK_ALSO],
      keepsKeys: true,
      keywords: ["history", "previous", "return"],
      when: (ctx) => layoutStore.getSteps(ctx.pane).back.length > 0,
      run: (ctx) => paneBack(ctx.pane),
    },
    {
      id: "layout.paneForward",
      title: "Forward in focused pane",
      group,
      order: 1000,
      shortcut: FORWARD_SHORTCUT,
      also: [FORWARD_ALSO],
      keepsKeys: true,
      keywords: ["history", "next"],
      when: (ctx) => layoutStore.getSteps(ctx.pane).forward.length > 0,
      run: (ctx) => paneForward(ctx.pane),
    },
    {
      id: "layout.reopenRight",
      title: "Reopen right pane",
      group,
      order: 1000,
      keywords: ["undo", "close", "history", "side"],
      shortcut: REOPEN_RIGHT_SHORTCUT,
      when: (ctx) => ctx.views.right === null && layoutStore.getSteps("right").back.length > 0,
      run: reopenRight,
    },
    {
      id: "layout.closeRight",
      title: "Close right pane",
      group,
      order: 1000,
      keywords: ["hide", "side"],
      when: (ctx) => ctx.views.right !== null,
      run: () => closePane("right"),
    },
  ];
}

/** One palette command per settings page, the shell's and the running features': "Settings: Schedules". */
export function settingsCommands(
  pages: readonly SettingsPage[],
  open: (page: string) => void,
): FeatureCommand[] {
  return pages.map((page) => ({
    id: `settings.${page.id}`,
    title: `Settings: ${page.title}`,
    group: "Settings",
    order: 1050,
    keywords: ["preferences", "options", ...(page.keywords ?? [])],
    run: () => open(page.id),
  }));
}
