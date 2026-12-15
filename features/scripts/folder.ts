// dev-hub's scripts folder (docs/specs/scripts.md): `$DEV_HUB_HOME/scripts`, where the
// commands dev-hub runs for the person live by default. Outside every project, like the
// library. Made at start with a README; the starting files "New script" writes.

import { devHubHome } from "@dev-hub/core";
import { constants } from "node:fs";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ScriptKind } from "./kinds.ts";

export const README = "README.md";

/** The folder, as named (not resolved). */
export const scriptsDir = () => join(devHubHome(), "scripts");

/** The folder as it really is; its own name when it doesn't exist. */
export const realDir = () => realpath(scriptsDir()).catch(() => scriptsDir());

/** Whether `path` lies in `root` (both written as they really are). */
export const within = (path: string, root: string) => {
  const rel = relative(root, path);
  return rel !== "" && !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};

export { KINDS, NAME, type ScriptKind } from "./kinds.ts";

const README_TEXT = `# dev-hub scripts

This folder holds the commands dev-hub runs for you: workspace adapters, trigger
scripts and an editor wrapper. dev-hub made it; it is yours. Settings → Scripts
lists each file, which settings use it and whether its pin still holds.

- **Agents may write drafts here.** They never make a file executable, pin it or
  point a setting at it: you do that in Settings (or approve a setting proposal
  that names the file and shows its fingerprint).
- **Pinned.** When you set a command, dev-hub keeps a hash of its file. A file that
  changes afterwards stops what uses it until you confirm it (Settings → Scripts,
  Re-pin) or set the command again.
- **No shell.** Each command runs as a file with fixed arguments, in a cut
  environment (PATH, HOME, LANG, TMPDIR and the kind's own variables).

## Workspace adapter

Settings → Project settings → Workspaces → Custom. Run as
\`<file> <arguments…> create|status|remove\`, one JSON object on standard input
(\`protocol: 1\` plus the fields below) and one JSON object on standard output.

| Verb   | stdin                                                   | stdout                                                         |
| ------ | ------------------------------------------------------- | -------------------------------------------------------------- |
| create | \`project {id, path}\`, \`ticket {id, key, title, slug}\` | \`{ "path": "…", "branch": "…" }\` (a folder inside the project) |
| status | the same, plus \`workspace {path, branch}\`               | \`{ "status": "ok" \\| "missing" \\| "broken", "message"? }\`     |
| remove | the same as status                                      | any object                                                     |

Force mode (T-84, docs/specs/workspace-cleanup-ask.md): \`status\` may answer
\`"removeForce": true\` to say \`remove\` can discard uncommitted changes. When you
choose Remove anyway, \`remove\` gets \`"force": true\` on its standard input.

An error is \`{ "error": { "message": "…" } }\` or a non-zero exit (the first line
of standard error).

## Trigger script

A trigger's "Run my script" action (Settings → Triggers). Run with its fixed
arguments, in a folder of dev-hub's own, with one JSON object on standard input:
\`{ protocol: 1, trigger, item, previous, project }\`. Text an agent can write never
reaches the arguments. Exit 0 when done.

## Editor wrapper

Settings → Files → the editor's command, e.g. \`<file> {path} {line}\`. Run with no
shell each time you open a file: \`{path}\` is the file, \`{line}\` its line (left out
without one), \`{project}\` the project's folder. It must open its own window and
return. Unlike an editor program elsewhere, a wrapper kept here is pinned.
`;

/** The starting file of each kind: its name and text. Written non-executable. */
export const TEMPLATES: Record<ScriptKind, { text: string }> = {
  workspace: {
    text: `#!/usr/bin/env node
// A dev-hub workspace adapter (Settings → Project settings → Workspaces → Custom).
// dev-hub runs it as \`<this file> <arguments…> create|status|remove\`, with one JSON
// object on standard input and one expected on standard output:
//   create  {protocol, project: {id, path}, ticket: {id, key, title, slug}} → {path, branch?}
//   status  the same plus workspace: {path, branch} → {status: "ok"|"missing"|"broken", message?, removeForce?}
//   remove  the same as status, plus force: true when you chose Remove anyway → {}
// An error: {"error": {"message": "…"}}, or a non-zero exit with a line on standard error.
// Make it executable (chmod +x) and set it in Settings: dev-hub pins it then.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const verb = process.argv.at(-1);
const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const reply = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

switch (verb) {
  case "create": {
    const path = join(input.project.path, ".claude", "worktrees", input.ticket.key);
    const branch = \`\${input.ticket.key.toLowerCase()}-\${input.ticket.slug}\`;
    if (!existsSync(path)) git(input.project.path, "worktree", "add", "-b", branch, path);
    reply({ path, branch });
    break;
  }
  case "status":
    // removeForce: remove discards uncommitted changes when asked with force.
    reply(existsSync(input.workspace.path) ? { status: "ok", removeForce: true } : { status: "missing" });
    break;
  case "remove":
    git(input.project.path, "worktree", "remove", ...(input.force ? ["--force"] : []), input.workspace.path);
    reply({});
    break;
  default:
    reply({ error: { message: \`unknown verb \${verb}\` } });
}
`,
  },
  trigger: {
    text: `#!/usr/bin/env node
// A dev-hub trigger script: a trigger's "Run my script" action (Settings → Triggers).
// dev-hub runs it with its fixed arguments and no shell, in a folder of its own, and
// writes one JSON object on standard input: {protocol: 1, trigger, item, previous, project}.
// Exit 0 when done; a non-zero exit fails the action (the first line of standard error says why).
// Make it executable (chmod +x) and set it on the action: dev-hub pins it then.
import { readFileSync } from "node:fs";

const { trigger, item, project } = JSON.parse(readFileSync(0, "utf8"));
console.log(\`\${trigger.name}: \${item.key ?? item.id} in \${project?.name ?? "all projects"}\`);
`,
  },
  editor: {
    text: `#!/bin/sh
# A dev-hub editor wrapper (Settings → Files → the editor's command), set as
#   <this file> {path} {line}
# dev-hub runs it with no shell each time you open a file: {path} is the file and
# {line} its line (left out without one). It must open a window and return.
# Make it executable (chmod +x); a wrapper kept here is pinned, so a change asks you first.
path="$1"
line="\${2:-1}"
exec code -g "$path:$line"
`,
  },
};

/** Makes the folder and its README when missing; leaves what is there alone. */
export async function ensureFolder(): Promise<void> {
  await mkdir(scriptsDir(), { recursive: true });
  await writeFile(join(scriptsDir(), README), README_TEXT, { flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    },
  );
}

export type FolderFile = { name: string; path: string; executable: boolean };

/** The folder's files (its README and hidden files left out), by name. */
export async function folderFiles(): Promise<FolderFile[]> {
  const dir = await realDir();
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: FolderFile[] = [];
  for (const name of names.sort()) {
    if (name === README || name.startsWith(".")) continue;
    const path = join(dir, name);
    const s = await stat(path).catch(() => null);
    if (!s?.isFile()) continue;
    files.push({ name, path, executable: (s.mode & (constants.S_IXUSR ?? 0o100)) !== 0 });
  }
  return files;
}
