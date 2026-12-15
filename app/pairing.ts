// Where a pairing link goes (ADR 0006): the terminal dev-hub runs in, and
// nowhere else. `node app/server.ts` (daily, development, or on any other
// home) writes it to stdout when that is a terminal, else straight to the
// controlling terminal (/dev/tty), else nowhere: a link must never land in a
// log file or a pipe a session could read. The scratch tools (`pnpm demo`,
// the stress scenario) write it to stdout, to the agent that started that
// instance and owns it.

import { closeSync, openSync, writeSync } from "node:fs";
import { createPairing, type Pairing } from "@dev-hub/core/server";

export type TerminalPairingOptions = {
  /** The paired browsers' hashes (DEV_HUB_HOME/paired-browsers.json). */
  file: string;
  /** Where the browser opens dev-hub: http://localhost:<port> (5273 in development). */
  base: string;
  /** Write to stdout, terminal or not: the scratch tools only (app/scratch.ts). */
  toStdout: boolean;
  /** For tests. */
  write?: (text: string) => boolean;
};

/** Writes to the terminal only; false when there is none. */
function toTerminal(text: string): boolean {
  if (process.stdout.isTTY) {
    process.stdout.write(text);
    return true;
  }
  try {
    const tty = openSync("/dev/tty", "w");
    try {
      writeSync(tty, text);
    } finally {
      closeSync(tty);
    }
    return true;
  } catch {
    return false;
  }
}

const short = (agent: string) =>
  /Firefox/.test(agent)
    ? "Firefox"
    : /Edg\//.test(agent)
      ? "Edge"
      : /Chrome/.test(agent)
        ? "Chrome"
        : /Safari/.test(agent)
          ? "Safari"
          : "a browser";

export function terminalPairing(options: TerminalPairingOptions): Pairing {
  const write =
    options.write ??
    (options.toStdout ? (text: string) => process.stdout.write(text) || true : toTerminal);
  let warned = false;
  return createPairing({
    file: options.file,
    show: (code) => {
      const shown = write(
        "\n  Pair a browser with dev-hub: open this link in it (it works once, for 10 minutes)\n" +
          `  ${options.base}/#pair=${code}\n\n`,
      );
      if (!shown && !warned) {
        warned = true;
        console.error(
          "dev-hub: a pairing link was asked for, but dev-hub runs without a terminal to show it in",
        );
      }
    },
    onPaired: (agent) => {
      const at = new Date().toTimeString().slice(0, 5);
      write(
        `dev-hub: ${short(agent)} paired at ${at}. Not you? Delete ${options.file} and restart.\n`,
      );
    },
  });
}
