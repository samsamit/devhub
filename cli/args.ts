// Turns `devhub ...` arguments into a command. Verb input comes as one JSON
// object (`devhub projects.add '{"path":"."}'`) or as flags
// (`devhub projects.add --path .`); a flag's value is JSON when it parses and
// the schema doesn't ask for a string, else the text itself. `-` in place of
// the JSON reads it from stdin: the one way to give a verb a secret, since a
// command line stays in the shell's history and shows in the process list.

export type Command =
  | { cmd: "usage" }
  | { cmd: "verbs"; json: boolean }
  | { cmd: "help"; verb: string; json: boolean }
  | { cmd: "mcp" }
  | { cmd: "call"; verb: string; input: Input; pretty: boolean };

/** Raw input: one JSON value, JSON still to be read from stdin, or flags still to be typed against the verb's schema. */
export type Input = { json: unknown } | { stdin: true } | { flags: Record<string, string | true> };

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): Command {
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h") return { cmd: "usage" };
  if (first === "verbs") return { cmd: "verbs", json: rest.includes("--json") };
  if (first === "mcp") return { cmd: "mcp" };
  if (first === "help") {
    const verb = rest.find((a) => !a.startsWith("--"));
    return verb ? { cmd: "help", verb, json: rest.includes("--json") } : { cmd: "usage" };
  }

  let pretty = false;
  let json: unknown;
  let hasJson = false;
  let stdin = false;
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--pretty") {
      pretty = true;
    } else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const next = rest[i + 1];
        // A flag followed by another flag, or by nothing, is `true`.
        if (next === undefined || next.startsWith("--")) flags[arg.slice(2)] = true;
        else flags[arg.slice(2)] = rest[++i]!;
      }
    } else if (arg === "-" && !hasJson) {
      stdin = hasJson = true;
    } else if (!hasJson) {
      try {
        json = JSON.parse(arg);
      } catch {
        // The argument is not repeated: it may be a secret typed in the wrong place.
        throw new UsageError(
          "the input is not JSON; pass it as '{...}', as --key value, or - for stdin",
        );
      }
      hasJson = true;
    } else {
      throw new UsageError("unexpected argument after the input");
    }
  }
  if (hasJson && Object.keys(flags).length > 0) {
    throw new UsageError("pass the input either as JSON or as --key value flags, not both");
  }
  const input: Input = stdin ? { stdin } : hasJson ? { json } : { flags };
  return { cmd: "call", verb: first, input, pretty };
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
};

/** Builds the verb's input from flags, typed by its JSON schema's properties. */
export function inputFromFlags(flags: Record<string, string | true>, schema: unknown): object {
  const props = (schema as JsonSchema | undefined)?.properties ?? {};
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flags)) {
    if (value === true) {
      input[key] = true;
      continue;
    }
    const prop = props[key];
    const wantsString =
      prop?.type === "string" ||
      (prop?.enum !== undefined && prop.enum.every((e) => typeof e === "string"));
    if (wantsString) {
      input[key] = value;
      continue;
    }
    try {
      input[key] = JSON.parse(value);
    } catch {
      input[key] = value;
    }
  }
  return input;
}
