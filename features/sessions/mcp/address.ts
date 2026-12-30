// The one rule for the sign-in address Claude Code gives: dev-hub (before it hands the address
// out) and the browser (before a tab goes there) both apply it.

/** The sign-in address, if a browser may be sent there: https, or http on this machine. */
export function safeAuthUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return value;
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    return url.protocol === "http:" && local ? value : null;
  } catch {
    return null;
  }
}
