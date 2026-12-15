// Runs the person's own command once per call (connectors.md 9): the
// connection's file with its fixed arguments and the verb last, one JSON
// object on standard input, one on standard output. Core's runner
// (`core/commands.ts`) gives it only PATH, HOME, LANG, TMPDIR and
// DEV_HUB_CONNECTION and kills its whole process group after 30 seconds or
// 8 MB of output; here it runs in the connection's own folder. The secret, if
// there is one, goes on standard input only, and is scrubbed from anything
// said back.

import { mkdirSync } from "node:fs";
import {
  COMMAND_MAX_BYTES,
  COMMAND_TIMEOUT_MS,
  CommandError,
  firstLine,
  runPersonCommand,
} from "@dev-hub/core";
import { ConnectorError } from "../../engine/kind.ts";
import { ErrorSchema } from "./protocol.ts";

export const TIMEOUT_MS = COMMAND_TIMEOUT_MS;
export const MAX_BYTES = COMMAND_MAX_BYTES;

export type Run = {
  command: string;
  args: readonly string[];
  verb: string;
  input: Record<string, unknown>;
  /** The connection's id, in DEV_HUB_CONNECTION. */
  connection: string;
  folder: string;
  /** Scrubbed from every message. */
  secret?: string;
  timeoutMs?: number;
  maxBytes?: number;
};

/** The command's answer as JSON; a ConnectorError for an error object, a failure or a non-JSON answer. */
export async function runCommand(run: Run): Promise<unknown> {
  const scrub = (text: string) =>
    (run.secret ? text.replaceAll(run.secret, "[secret]") : text).slice(0, 200);
  mkdirSync(run.folder, { recursive: true });
  let result;
  try {
    result = await runPersonCommand({
      command: run.command,
      args: [...run.args, run.verb],
      cwd: run.folder,
      env: { DEV_HUB_CONNECTION: run.connection },
      stdin: JSON.stringify({ protocol: 1, ...run.input }),
      timeoutMs: run.timeoutMs ?? TIMEOUT_MS,
      maxBytes: run.maxBytes ?? MAX_BYTES,
    });
  } catch (error) {
    const message = error instanceof CommandError ? error.message : String(error);
    throw new ConnectorError("source", scrub(message));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }
  const error = ErrorSchema.safeParse(parsed);
  if (error.success) {
    const { kind, message, retryAt } = error.data.error;
    const at = retryAt ? Date.parse(retryAt) : NaN;
    throw new ConnectorError(kind, scrub(message), Number.isFinite(at) ? at : undefined);
  }
  if (result.code !== 0) {
    const line = firstLine(result.stderr);
    throw new ConnectorError(
      "source",
      scrub(`the command failed (exit ${result.code})${line ? `: ${line}` : ""}`),
    );
  }
  if (parsed === undefined) {
    throw new ConnectorError("source", scrub(`the command's answer to ${run.verb} isn't JSON`));
  }
  return parsed;
}
