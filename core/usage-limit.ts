// What a provider's usage windows say about when Claude is usable again, for the
// features that hold work back while a limit stands (schedules, triggers).

type Window = { status: string; resetsAt: string | null } | null;

/** The latest reset ahead of a rejected usage-limit window (epoch ms), or null when none holds. */
export function limitResetAt(limits: Readonly<Record<string, Window>>, now: number): number | null {
  const ahead = Object.values(limits)
    .filter((w) => w?.status === "rejected" && w.resetsAt)
    .map((w) => Date.parse(w!.resetsAt!))
    .filter((at) => at > now);
  return ahead.length > 0 ? Math.max(...ahead) : null;
}
