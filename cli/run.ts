// The `devhub` command (P4): dev-hub's verbs from a terminal. Every call is an
// agent's (ADR 0006): the CLI can't prove it is the person without a secret a
// session running as the same user could read as well, so a session's
// `devhub` and the person's own are the same. Person-only verbs (approve,
// `agents: false`, a secret input) are refused here and done in the UI.
//
//   devhub verbs [--json]              list the verbs
//   devhub help <verb> [--json]        a verb's description and input
//   devhub <verb> ['{json}' | - | --key value ...] [--pretty]   (- reads the JSON from stdin)
//   devhub mcp                         stdio MCP server for agents (no person-only verbs)
//
// Exit codes: 0 done, 2 the verb refused (422), 1 anything else.

import { inputFromFlags, parseArgs, UsageError, type Command } from "./args.ts";
import { createHubClient, hubUrl, type Fetch, type HubClient } from "./client.ts";
import { pretty, verbHelp, verbList } from "./format.ts";
import { serveMcp } from "./mcp.ts";

export const USAGE = `devhub: dev-hub's verbs from the terminal

  devhub verbs [--json]                   list every verb
  devhub help <verb> [--json]             a verb's description and input
  devhub <verb> ['{"key":"value"}']       call a verb with JSON input
  devhub <verb> [--key value ...]         ... or with flags
  devhub <verb> -                         ... or with JSON from stdin
                [--pretty]                print a compact human form, not JSON
  devhub mcp                              run an MCP server (stdio) for agents

Every call runs as an agent's, yours included: only a paired browser proves
it is you, so verbs only you may call (approve, settings, secrets) are done
in the dev-hub UI.

Server: DEV_HUB_URL, else http://127.0.0.1:$DEV_HUB_PORT (default 5280).
Add to Claude Code: claude mcp add devhub -- node <dev-hub>/cli/main.ts mcp`;

export type RunDeps = {
  env?: Record<string, string | undefined>;
  fetch?: Fetch;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Runs `devhub mcp`; tests replace it. */
  mcp?: (client: HubClient) => Promise<void>;
  /** Everything on stdin, for `devhub <verb> -`; tests replace it. */
  stdin?: () => Promise<string>;
};

async function readStdin(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  return text;
}

/** Runs one command and resolves with its exit code. */
export async function run(argv: readonly string[], deps: RunDeps = {}): Promise<number> {
  const out = deps.out ?? ((t) => process.stdout.write(`${t}\n`));
  const err = deps.err ?? ((t) => process.stderr.write(`${t}\n`));
  let command: Command;
  try {
    command = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    err(`devhub: ${error.message}`);
    return 1;
  }
  if (command.cmd === "usage") {
    out(USAGE);
    return 0;
  }

  const env = deps.env ?? process.env;
  const client = createHubClient(hubUrl(env), deps.fetch);
  try {
    const stdin = deps.stdin ?? readStdin;
    return await execute(command, client, { out, err, mcp: deps.mcp ?? serveMcp, stdin });
  } catch (error) {
    err(`devhub: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

async function execute(
  command: Exclude<Command, { cmd: "usage" }>,
  client: HubClient,
  io: {
    out: (t: string) => void;
    err: (t: string) => void;
    mcp: (c: HubClient) => Promise<void>;
    stdin: () => Promise<string>;
  },
): Promise<number> {
  switch (command.cmd) {
    case "mcp":
      await io.mcp(client);
      return 0;
    case "verbs": {
      const verbs = await client.verbs();
      io.out(command.json ? JSON.stringify(verbs, null, 2) : verbList(verbs));
      return 0;
    }
    case "help": {
      const verb = (await client.verbs()).find((v) => v.name === command.verb);
      if (!verb) {
        io.err(`devhub: no verb "${command.verb}"; see devhub verbs`);
        return 1;
      }
      io.out(command.json ? JSON.stringify(verb.input, null, 2) : verbHelp(verb));
      return 0;
    }
    case "call": {
      // Asked first, so a person-only verb's input (a secret, say) is never sent.
      const verb = (await client.verbs()).find((v) => v.name === command.verb);
      if (verb && !verb.agents) {
        io.err(
          `devhub: ${command.verb} is the person's alone, in the dev-hub UI: the CLI calls ` +
            "as an agent, since a session could run it too (ADR 0006).",
        );
        return 1;
      }
      let input: unknown;
      if ("stdin" in command.input) {
        try {
          input = JSON.parse(await io.stdin());
        } catch {
          io.err("devhub: the input on stdin is not JSON");
          return 1;
        }
      } else if ("json" in command.input) {
        input = command.input.json;
      } else {
        // Flags are typed by the verb's schema, so `--id 123` stays a string id.
        if (!verb) {
          io.err(`devhub: no verb "${command.verb}"; see devhub verbs`);
          return 1;
        }
        input = inputFromFlags(command.input.flags, verb.input);
      }
      const result = await client.call(command.verb, input);
      if (!result.ok) {
        io.err(`devhub: ${command.verb}: ${result.error}`);
        return result.status === 422 ? 2 : 1;
      }
      io.out(command.pretty ? pretty(result.output) : JSON.stringify(result.output, null, 2));
      return 0;
    }
  }
}
