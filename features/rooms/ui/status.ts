// How a room's and a member's state reads: a label in a status tone, never
// colour alone (dev-hub-ui rule 5).

import type { Delivery, RoomStatus } from "../contract.ts";

export type Tone = { label: string; tone: string; soft: string };

export const ROOM_STATUS: Record<RoomStatus, Tone> = {
  proposed: { label: "Needs your OK", tone: "text-status-waiting", soft: "bg-status-waiting-soft" },
  open: { label: "Open", tone: "text-status-success", soft: "bg-status-success-soft" },
  paused: { label: "Paused", tone: "text-status-warning", soft: "bg-status-warning-soft" },
  closed: { label: "Closed", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
};

/** A member's session status, in the sessions feature's words (status.test.ts pins them). */
export const SESSION_STATUS: Record<string, Tone> = {
  starting: { label: "Starting", tone: "text-status-info", soft: "bg-status-info-soft" },
  running: { label: "Running", tone: "text-status-info", soft: "bg-status-info-soft" },
  waiting: { label: "Needs you", tone: "text-status-waiting", soft: "bg-status-waiting-soft" },
  idle: { label: "Idle", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  stopped: { label: "Stopped", tone: "text-status-neutral", soft: "bg-status-neutral-soft" },
  error: { label: "Error", tone: "text-status-danger", soft: "bg-status-danger-soft" },
};

export const DELIVERY: Record<Delivery, Tone> = {
  delivered: { label: "delivered", tone: "text-muted-foreground", soft: "" },
  waiting: { label: "waiting", tone: "text-status-warning", soft: "bg-status-warning-soft" },
  "not delivered": {
    label: "not delivered",
    tone: "text-status-danger",
    soft: "bg-status-danger-soft",
  },
};
