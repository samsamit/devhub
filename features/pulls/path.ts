// The one check a file path in a PR passes (code-references.md): pure, shared by the verb's
// zod input and the UI's links, so neither reads a path the other would refuse.

export const MAX_PATH = 4096;

/**
 * Why `path` isn't a plain relative path inside a repo, or null when it is: at most 4,096
 * characters, no NUL or line break, no leading `/`, no empty, `.` or `..` segment.
 */
export function checkPath(path: string): string | null {
  if (path.length === 0) return "a file path can't be empty";
  if (path.length > MAX_PATH) return `a file path is at most ${MAX_PATH} characters`;
  if (/[\0\r\n]/.test(path)) return "a file path has no NUL or line break";
  if (path.startsWith("/")) return "a file path is relative to the repo, with no leading /";
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return "a file path has no empty, . or .. segment";
    }
  }
  return null;
}
