// Who is who in a room's log (docs/specs/room-view.md 1): each member's
// stable colour, initials and role, the lead's and the person's own look.
// Colour is never text: it marks avatar rings and message edges only, and a
// name or initials always go with it (dev-hub-ui rule 5).

import { ALL, LEAD, MAIN_LEAD, USER, type Room } from "../contract.ts";

export type PersonKind = "member" | "lead" | "user" | "all";

export type Person = {
  /** The name messages use: a member's, `lead`, `user` or `all`. */
  name: string;
  kind: PersonKind;
  /** What the view calls it: the member's name, "lead", "You" or "all". */
  label: string;
  /** One or two letters for its avatar. */
  initials: string;
  /** Its library role's short name, when it says more than the name; else null. */
  role: string | null;
  /** Its colour, 0–4 (chart-1…5), for members only; null for the others. */
  tone: number | null;
};

/**
 * Static class lists, so Tailwind sees every one. Dark uses chart-1…5 (they follow the
 * appearance, T-33). In light, shadcn's default chart-4 and chart-5 are both amber next
 * to chart-1's orange, so those two places take the waiting and info hues instead.
 */
export const TONE_RING = [
  "ring-chart-1",
  "ring-chart-2",
  "ring-chart-3",
  "ring-status-waiting dark:ring-chart-4",
  "ring-status-info dark:ring-chart-5",
] as const;
export const TONE_EDGE = [
  "border-l-chart-1",
  "border-l-chart-2",
  "border-l-chart-3",
  "border-l-status-waiting dark:border-l-chart-4",
  "border-l-status-info dark:border-l-chart-5",
] as const;
export const TONE_FILL = [
  "bg-chart-1/15",
  "bg-chart-2/15",
  "bg-chart-3/15",
  "bg-status-waiting/15 dark:bg-chart-4/15",
  "bg-status-info/15 dark:bg-chart-5/15",
] as const;

/** `reviewer-2` → `R2`, `edge-cases` → `EC`, `planner` → `PL`. */
export function initialsOf(name: string): string {
  const parts = name.split(/[-_\s]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

/** `dev-hub:plan-critic` → `plan-critic`; null when it says no more than the name. */
function shortRole(role: string, name: string): string | null {
  const short = role.includes(":") ? role.slice(role.indexOf(":") + 1) : role;
  return short === name ? null : short;
}

/** Everyone a room's log names, by name; unknown names (a member since removed) get a neutral look. */
export function peopleOf(room: Pick<Room, "members">): (name: string) => Person {
  const map = new Map<string, Person>();
  let next = 0;
  for (const m of room.members) {
    if (m.name === LEAD) {
      map.set(LEAD, lead);
      continue;
    }
    map.set(m.name, {
      name: m.name,
      kind: "member",
      label: m.name,
      initials: initialsOf(m.name),
      role: shortRole(m.role, m.name),
      tone: next++ % TONE_RING.length,
    });
  }
  map.set(USER, user);
  map.set(ALL, all);
  map.set(MAIN_LEAD, mainLead);
  if (!map.has(LEAD)) map.set(LEAD, lead);
  return (name) =>
    map.get(name) ?? {
      name,
      kind: "member",
      label: name,
      initials: initialsOf(name),
      role: null,
      tone: null,
    };
}

const lead: Person = {
  name: LEAD,
  kind: "lead",
  label: "lead",
  initials: "LD",
  role: null,
  tone: null,
};
/** The person's main lead posting in a room (docs/specs/room-lead.md): the lead's look. */
const mainLead: Person = {
  name: MAIN_LEAD,
  kind: "lead",
  label: "main lead",
  initials: "ML",
  role: null,
  tone: null,
};
const user: Person = {
  name: USER,
  kind: "user",
  label: "You",
  initials: "YO",
  role: null,
  tone: null,
};
const all: Person = {
  name: ALL,
  kind: "all",
  label: "all",
  initials: "AL",
  role: null,
  tone: null,
};
