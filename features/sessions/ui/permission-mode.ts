// The permission mode picker's rules, apart from React: labels, which modes
// are risky and Shift+Tab's cycle (as in Claude Code). New sessions start in
// the user's start mode (start-mode-data.ts).

import { PERMISSION_MODES, type PermissionMode } from "../chat.ts";

export { PERMISSION_MODES, type PermissionMode };

export const MODE_INFO: Record<PermissionMode, { label: string; detail: string }> = {
  default: {
    label: "Ask before edits",
    detail: "Asks before editing files or running commands.",
  },
  acceptEdits: {
    label: "Accept edits",
    detail: "Edits files without asking; asks before other commands.",
  },
  plan: { label: "Plan only", detail: "Reads and plans; changes nothing until you approve." },
  auto: { label: "Auto", detail: "A classifier approves or refuses; asks when unsure." },
  dontAsk: { label: "Don't ask", detail: "Never asks: refuses anything not pre-allowed." },
  bypassPermissions: {
    label: "Bypass permissions",
    detail: "Runs every tool call without asking. Risky.",
  },
};

/** Modes that take a confirmation. */
export const isRisky = (mode: PermissionMode) => mode === "bypassPermissions" || mode === "dontAsk";

/** Shift+Tab's cycle; it never enters a risky mode. */
export const CYCLE = ["default", "acceptEdits", "plan"] as const satisfies PermissionMode[];

/** The next mode for Shift+Tab; any mode outside the cycle goes back to default. */
export function nextInCycle(mode: PermissionMode): PermissionMode {
  const at = (CYCLE as readonly PermissionMode[]).indexOf(mode);
  return at === -1 ? "default" : CYCLE[(at + 1) % CYCLE.length]!;
}

/** The modes sessions.start takes; looser ones are set with sessions.setPermissionMode after. */
export const startsWith = (mode: PermissionMode) => mode === "default" || mode === "plan";
