// The project the user last started a session in: where "New session" opens
// next. Kept in localStorage (guarded); `pickProject` is the pure choice.

const KEY = "dev-hub.sessions.lastProject";

/** The project to start in: the asked one, else the last used, else the first; "" with none. */
export function pickProject(
  projectIds: readonly string[],
  asked: string | undefined,
  last: string | null,
): string {
  if (asked && projectIds.includes(asked)) return asked;
  if (last && projectIds.includes(last)) return last;
  return projectIds[0] ?? "";
}

export function lastProject(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberProject(id: string) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Not remembered; the first project stays the default.
  }
}
