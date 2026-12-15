// The project the harness view shows: the asked one, else the last one shown
// here, else the first. Kept in localStorage (guarded).

const KEY = "dev-hub.harness.project";

export function chooseProject(ids: readonly string[], asked: string | undefined): string {
  if (asked && ids.includes(asked)) return asked;
  const last = remembered();
  if (last && ids.includes(last)) return last;
  return ids[0] ?? "";
}

function remembered(): string | null {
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
