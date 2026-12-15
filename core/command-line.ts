// A command line as text for the person (pure, so the browser's code may use it too).

/**
 * A command line as text to show the person, verbatim: each argument as it is,
 * one quoted (JSON) when it is empty or holds whitespace, a quote or a
 * character that can't be seen (a control or format character, written
 * escaped), so no argument can pass for two or for another (ADR 0016).
 */
export const commandLineText = (command: string, args: readonly string[]): string =>
  [command, ...args].map((a) => (a === "" || UNSAFE.test(a) ? quoted(a) : a)).join(" ");

const UNSAFE = /[\s"'\\\p{Cc}\p{Cf}]/u;
const quoted = (a: string) =>
  JSON.stringify(a).replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );

/**
 * A command line as the person types it, as its parts: split at spaces, with a part in
 * double or single quotes held together (`"/Applications/My Editor.app/bin/ed" {path}`). Within
 * double quotes `\\"` and `\\\\` are a quote and a backslash, as `commandLineText` writes them; nothing
 * else is special, and no shell reads it. Null when a quote isn't closed.
 */
export function parseCommandLine(line: string): string[] | null {
  const parts: string[] = [];
  let part: string | null = null;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && c === "\\" && /["\\]/.test(line[i + 1] ?? "")) part += line[++i]!;
      else part += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      part ??= "";
    } else if (/\s/.test(c)) {
      if (part !== null) parts.push(part);
      part = null;
    } else part = (part ?? "") + c;
  }
  if (quote) return null;
  if (part !== null) parts.push(part);
  return parts;
}
