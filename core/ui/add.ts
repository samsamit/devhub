// Adds shadcn components into core/ui/components (D14):
//   node core/ui/add.ts button dialog ...
// Runs `shadcn add` from core/, then fixes the `import { cn } from "cn"` that
// shadcn 4.22–4.23 writes regardless of the configured utils alias, and turns
// one component's import of another into a relative one.
//
// Files already in core/ui are never replaced. shadcn asks "overwrite?" once
// per existing file a component pulls in, and its prompt can't be answered
// reliably through a pipe (it hangs from the second question on). So it runs
// with `--overwrite` (no questions) and every file that existed before gets
// its old content back afterwards; only new files stay.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const names = process.argv.slice(2);
if (names.length === 0) {
  console.error("usage: node core/ui/add.ts <component...>");
  process.exit(1);
}

const ui = import.meta.dirname;
const core = join(ui, "..");
const watched = ["components", "lib", "hooks"].map((d) => join(ui, d));

function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

const before = new Map(watched.flatMap(filesIn).map((path) => [path, readFileSync(path)]));

try {
  execFileSync("pnpm", ["dlx", "shadcn@4.23.0", "add", ...names, "--yes", "--overwrite"], {
    cwd: core,
    stdio: ["ignore", "inherit", "inherit"],
  });
} finally {
  for (const [path, content] of before) {
    if (!existsSync(path) || !readFileSync(path).equals(content)) writeFileSync(path, content);
  }
}

const added = watched.flatMap(filesIn).filter((path) => !before.has(path));
for (const path of added) {
  const text = readFileSync(path, "utf8");
  const fixed = text
    .replace(/from "cn"/g, 'from "../lib/utils.ts"')
    .replace(/from "@dev-hub\/core\/ui\/components\/([\w-]+)"/g, 'from "./$1.tsx"');
  if (fixed !== text) writeFileSync(path, fixed);
}
// shadcn's own formatting differs from dev-hub's; format what was added.
if (added.length) execFileSync("pnpm", ["exec", "vp", "fmt", ...added], { stdio: "inherit" });
console.log(
  added.length
    ? `Added: ${added.map((p) => p.slice(ui.length + 1)).join(", ")}`
    : "Nothing new: every file was already in core/ui.",
);
