// Spike (LOCAL-56, ADR 0001): can dev-hub keep a secret in the macOS Keychain
// through the `security` command alone (no native dependency), without the
// value ever being on a command line?
//
//   node keychain.ts
//
// It works on a throwaway keychain file in the temp folder, never on the
// login keychain, and deletes it at the end. macOS only.
//
// Findings (2026-11-27, macOS 27.2): under "The Keychain" at the top of main.ts.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.platform !== "darwin") {
  console.log("macOS only");
  process.exit(0);
}

const folder = mkdtempSync(join(tmpdir(), "dev-hub-spike-keychain-"));
const keychain = join(folder, "spike.keychain-db");
const security = (...args: string[]) => spawnSync("security", args, { encoding: "utf8" });
const SERVICE = "dev-hub-spike";
const NAME = "sessions.account.spike";
// Every character a shell or `security -i`'s own parser might trip on.
const VALUE = `sk-ant-oat01-spike "quoted" 'single' \\back $dollar\ttab é`;

try {
  security("create-keychain", "-p", "spike", keychain);
  security("unlock-keychain", "-p", "spike", keychain);

  // Set: `security -i` reads commands from stdin, so the value is never in argv
  // (`ps` shows only "security -i"). -X takes the value as hex: no quoting rules.
  // -U updates an existing item.
  const hex = Buffer.from(VALUE, "utf8").toString("hex");
  const set = spawnSync("security", ["-i"], {
    input: `add-generic-password -U -s ${SERVICE} -a ${NAME} -X ${hex} ${keychain}\n`,
    encoding: "utf8",
  });
  console.log("set            ", set.status === 0 ? "ok" : `failed: ${set.stderr.trim()}`);

  // Has: no -w, so nothing secret is printed; the exit code answers.
  const has = security("find-generic-password", "-s", SERVICE, "-a", NAME, keychain);
  console.log(
    "has            ",
    has.status === 0,
    "| output names the value:",
    has.stdout.includes('spike "'),
  );
  const hasNot = security("find-generic-password", "-s", SERVICE, "-a", "nope", keychain);
  console.log("has (absent)   ", hasNot.status === 0, `(exit ${hasNot.status})`);

  // Read: -w prints the value alone. A value that isn't plain ASCII comes back as hex.
  const read = security("find-generic-password", "-s", SERVICE, "-a", NAME, "-w", keychain);
  const printed = read.stdout.replace(/\n$/, "");
  const back = printed === VALUE ? printed : Buffer.from(printed, "hex").toString("utf8");
  console.log(
    "read           ",
    back === VALUE ? "the same value" : "DIFFERENT",
    printed === VALUE ? "(as text)" : "(printed as hex)",
  );

  // An ASCII-only value, as real tokens are.
  const ascii = "sk-ant-oat01-ABC_def-123";
  spawnSync("security", ["-i"], {
    input: `add-generic-password -U -s ${SERVICE} -a ascii -X ${Buffer.from(ascii).toString("hex")} ${keychain}\n`,
  });
  const readAscii = security("find-generic-password", "-s", SERVICE, "-a", "ascii", "-w", keychain);
  console.log(
    "read (ascii)   ",
    readAscii.stdout.trim() === ascii ? "the same value, as text" : "DIFFERENT",
  );

  // Any other process of the same user reads it without a prompt: here, a shell.
  const other = execFileSync(
    "sh",
    ["-c", `security find-generic-password -s ${SERVICE} -a ascii -w '${keychain}'`],
    {
      encoding: "utf8",
    },
  );
  console.log(
    "another process",
    other.trim() === ascii ? "reads it too, no prompt" : "can't read it",
  );

  const gone = security("delete-generic-password", "-s", SERVICE, "-a", NAME, keychain);
  console.log("delete         ", gone.status === 0 ? "ok" : "failed");
  console.log(
    "has (deleted)  ",
    security("find-generic-password", "-s", SERVICE, "-a", NAME, keychain).status === 0,
  );
} finally {
  security("delete-keychain", keychain);
  rmSync(folder, { recursive: true, force: true });
}
