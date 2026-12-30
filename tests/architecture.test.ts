// Architecture checks that span every feature (D8, P4). Lint covers imports;
// these cover what lint can't see.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  agentRefusal,
  createRegistry,
  migrate,
  openDatabase,
  resolveEnabled,
  type Feature,
} from "@dev-hub/core";

const root = join(import.meta.dirname, "..");
const featureNames = readdirSync(join(root, "features")).filter((d) =>
  statSync(join(root, "features", d)).isDirectory(),
);

async function loadFeatures(): Promise<Feature[]> {
  return Promise.all(
    featureNames.map(
      async (name) =>
        (await import(join(root, "features", name, "manifest.ts"))).default as Feature,
    ),
  );
}

/** Every feature that can run, as start-up resolves them: one whose requirement was deleted is left out. */
async function runnableFeatures(): Promise<Feature[]> {
  return resolveEnabled(await loadFeatures(), featureNames).features;
}

function filesUnder(dir: string): string[] {
  // Walked by hand: node_modules is never entered (a feature's holds thousands of files).
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : filesUnder(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("features", () => {
  it("each manifest is named after its folder", async () => {
    const features = await loadFeatures();
    expect(features.map((f) => f.name)).toEqual(featureNames);
  });

  it("all of them load together into one registry", async () => {
    expect(() => createRegistry([])).not.toThrow();
    createRegistry(await runnableFeatures());
  });

  it("every verb an agent may call declares its scope, so a session's tools can keep it in", async () => {
    const registry = createRegistry(await runnableFeatures());
    for (const verb of registry.verbs.values()) {
      if (agentRefusal(verb) !== undefined) continue;
      expect(verb.scope, `${verb.name} needs a scope (VerbScope) or agents: false`).toBeDefined();
      if (typeof verb.scope !== "object") continue;
      const { project, session, lists } = verb.scope;
      expect(project ?? session ?? lists, `${verb.name}: scope names no field`).toBeDefined();
      const input = Object.keys((verb.input as z.ZodObject).shape);
      for (const field of [project, session].filter((f) => f !== undefined)) {
        expect(input, `${verb.name}: scope names input field ${field}`).toContain(field);
      }
      if (lists) {
        const output = Object.keys((verb.output as z.ZodObject).shape);
        expect(output, `${verb.name}: scope lists output field ${lists}`).toContain(lists);
      }
    }
  });

  it("every verb is described well enough for the lead to use (P4)", async () => {
    for (const feature of await loadFeatures()) {
      expect(feature.description.length, `${feature.name}: description`).toBeGreaterThanOrEqual(20);
      for (const verb of feature.verbs) {
        expect(verb.description.length, `${verb.name}: description`).toBeGreaterThanOrEqual(30);
        for (const [label, schema] of [
          ["input", verb.input],
          ["output", verb.output],
        ] as const) {
          type Shape = { properties?: Record<string, { description?: string }> };
          const json = z.toJSONSchema(schema) as Shape & { anyOf?: Shape[] };
          // A union (pages.get's output) describes each of its shapes' fields.
          for (const shape of json.anyOf ?? [json]) {
            for (const [prop, def] of Object.entries(shape.properties ?? {})) {
              expect(
                def.description,
                `${verb.name} ${label}.${prop} needs .describe()`,
              ).toBeTruthy();
            }
          }
        }
        // An agent reads the description, not the output schema: it says what comes back.
        if (verb.agentReply) {
          expect(verb.description, `${verb.name}: say what agents get back`).toMatch(
            /Agents get back /,
          );
        }
      }
    }
  });

  it("only the settings on this list may be proposed (ADR 0016)", async () => {
    // A proposable verb puts a call the person approves in an agent's hands: settings only,
    // never deleting, hiring, pushes or anything outward-facing. Adding one is a reviewed
    // change to this list (docs/specs/setting-proposals.md 1.2).
    const PROPOSABLE = [
      "harness.setSetting",
      "hub.setAgentTool",
      "lead.setVisible",
      "projects.setEditor",
      "schedules.update",
      "sessions.setStartMode",
      "sync.setSetting",
      "workspaces.setSetting",
    ];
    const registry = createRegistry(await runnableFeatures());
    const found = [...registry.verbs.values()].filter((v) => v.proposable).map((v) => v.name);
    expect(found.toSorted()).toEqual(PROPOSABLE.toSorted());
    for (const name of found) {
      expect(name, `${name} looks like a delete, hire or push`).not.toMatch(
        /\.(delete|remove|hire|push|merge|send|comment|reply|review)/i,
      );
    }
  });

  it("every verb declares its risk, so agents never get approve verbs by default (D17)", async () => {
    for (const feature of await loadFeatures()) {
      for (const verb of feature.verbs) {
        expect(["read", "write", "approve"], `${verb.name}: risk`).toContain(verb.risk);
      }
    }
  });

  it("every input that carries a secret is marked, so agents can't call the verb and nothing keeps the value (ADR 0001)", async () => {
    // A field with such a name takes a credential the person gives; `secret` on the
    // verb is what keeps it from agents, transports and logs (core/secrets.ts).
    // By the name's last word, so `maxTokens` is no credential; one that is not a
    // credential after all (`pageToken`) is renamed (`pageCursor`).
    const credential = /(token|secret|password|passphrase|api_?key|credential)$/i;
    for (const feature of await loadFeatures()) {
      for (const verb of feature.verbs) {
        const fields = verb.input instanceof z.ZodObject ? Object.keys(verb.input.shape) : [];
        for (const field of fields.filter((f) => credential.test(f))) {
          expect(verb.secret ?? [], `${verb.name}: mark input "${field}" in secret`).toContain(
            field,
          );
        }
        if (!verb.secret?.length) continue;
        for (const field of verb.secret) {
          expect(fields, `${verb.name}: secret names input field ${field}`).toContain(field);
        }
        expect(agentRefusal(verb), `${verb.name} takes a secret`).toBeDefined();
      }
    }
  });

  it("get their secrets from core alone: none opens the store or names a feature for it", () => {
    for (const name of featureNames) {
      for (const file of filesUnder(join(root, "features", name))) {
        const text = readFileSync(file, "utf8");
        expect(text, file).not.toMatch(
          /core\/secrets|SecretBackend|scopedSecrets|registry\.secrets/,
        );
      }
    }
  });

  // The server loads a feature's manifest, and the browser build holds its ui/: a file the
  // manifest reaches that imports core's client would load React on the server.
  it("keep core's client (React) out of the files the server loads", () => {
    for (const name of featureNames) {
      const files = filesUnder(join(root, "features", name)).filter(
        (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"),
      );
      for (const file of files)
        expect(readFileSync(file, "utf8"), file).not.toMatch(/@dev-hub\/core\/client/);
    }
  });

  // Core can't tell a paired browser's click from a feature's `ctx.as("user")`, so no code may
  // name the verb that discards changes except workspaces' own ui and its definition (ADR 0018).
  it("name workspaces.removeAnyway only in workspaces' ui and its verb's own file (ADR 0018)", () => {
    const dirs = ["features", "core", "app", join("web", "src"), "cli"].map((d) => join(root, d));
    const hits = dirs
      .flatMap((d) => filesUnder(d))
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => readFileSync(f, "utf8").includes("workspaces.removeAnyway"));
    const own = join(root, "features", "workspaces");
    const allowed = (f: string) =>
      f.startsWith(join(own, "ui") + "/") || f === join(own, "verbs", "workspaces.ts");
    expect(hits.filter((f) => !allowed(f))).toEqual([]);
    expect(hits).toContain(join(own, "verbs", "workspaces.ts"));
  });

  it("depend on no workspace package but core (D8)", () => {
    for (const name of featureNames) {
      const pkg = JSON.parse(readFileSync(join(root, "features", name, "package.json"), "utf8"));
      const workspaceDeps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(
        (d) => d.startsWith("@dev-hub/"),
      );
      expect(workspaceDeps, `features/${name}`).toEqual(["@dev-hub/core"]);
    }
  });
});

describe("installed features and the default list (D8)", () => {
  const defaults = (
    JSON.parse(readFileSync(join(root, "features.json"), "utf8")) as {
      enabled: string[];
    }
  ).enabled;

  it("the default list names only installed features: a typo fails here, not at start-up", () => {
    const pkg = JSON.parse(readFileSync(join(root, "app", "package.json"), "utf8"));
    for (const name of defaults) {
      expect(pkg.dependencies, `features.json: ${name}`).toHaveProperty(`@dev-hub/feature-${name}`);
    }
  });

  it("the default list names no internal feature", async () => {
    const internal = (await loadFeatures()).filter((f) => f.internal).map((f) => f.name);
    for (const name of defaults) {
      expect(internal, `features.json: ${name} is internal`).not.toContain(name);
    }
  });

  it("every feature is installed: a dependency of the app, the one place that loads it", () => {
    const pkg = JSON.parse(readFileSync(join(root, "app", "package.json"), "utf8"));
    for (const name of featureNames) {
      expect(pkg.dependencies, `app/package.json`).toHaveProperty(`@dev-hub/feature-${name}`);
    }
  });

  it("the web build doesn't import an enabled list: the server says what runs", () => {
    const browser = [
      join(root, "web", "src"),
      join(root, "core", "client"),
      join(root, "core", "ui"),
    ];
    for (const file of browser.flatMap(filesUnder)) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/features\.json["']/);
    }
  });
});

describe("storage", () => {
  // `migrate` rejects any table, index, view or trigger not named
  // `<feature>_...`, so applying every feature's migrations checks the prefix.
  it("every feature's migrations apply and create only <feature>_ tables", async () => {
    migrate(openDatabase(":memory:"), await loadFeatures());
  });
});

describe("the user's own claude (D6, T-125)", () => {
  const sources = ["app", "cli", "core", "features", "scripts", "web/src"]
    .flatMap((dir) => filesUnder(join(root, dir)))
    .filter((file) => !/\.test\.tsx?$/.test(file));
  const having = (pattern: RegExp) =>
    sources
      .filter((f) => pattern.test(readFileSync(f, "utf8")))
      .map((f) => f.slice(root.length + 1));

  // The host's QueryFn requires pathToClaudeCodeExecutable, so a launch through it can't fall
  // back to the SDK's bundled claude; the SDK's own functions, which can, stay behind it.
  const starts =
    /(import|export)\s*\{[^}]*\b(?<!type )(query|startup|prewarm)\b[^}]*\}\s*from\s*"@anthropic-ai\/claude-agent-sdk[^"]*"|(import|export)\s*(\*|\()[^;]*"@anthropic-ai\/claude-agent-sdk/;
  const looks =
    /env(\.|\[")DEV_HUB_CLAUDE_PATH|"which",\s*\[[^\]]*"claude"|command -v claude|\b(spawn|spawnSync|exec|execSync|execFile|execFileSync)\(\s*["'`]claude\b|command:\s*"claude"/;

  it("one file takes what starts claude from the Agent SDK", () => {
    expect(having(starts)).toEqual(["features/sessions/manifest.ts"]);
  });

  it("only core/claude.ts looks for it, and nothing runs it by its bare name", () => {
    expect(having(looks)).toEqual(["core/claude.ts"]);
  });

  it("knows a bypass when it sees one", () => {
    for (const line of [
      'export { query } from "@anthropic-ai/claude-agent-sdk";',
      'import { type Options, query } from "@anthropic-ai/claude-agent-sdk/core";',
      'const sdk = await import("@anthropic-ai/claude-agent-sdk");',
    ])
      expect(line).toMatch(starts);
    for (const line of [
      'spawn("claude", ["-p"])',
      'runPersonCommand({ command: "claude" })',
      'execFileSync("which", ["-a", "claude"])',
    ])
      expect(line).toMatch(looks);
  });
});

describe("core", () => {
  it("never names a feature (D8)", () => {
    for (const file of filesUnder(join(root, "core"))) {
      const text = readFileSync(file, "utf8");
      for (const name of featureNames) {
        expect(
          new RegExp(`features/${name}\\b|@dev-hub/feature-${name}\\b`).test(text),
          `${file} names ${name}`,
        ).toBe(false);
      }
    }
  });

  // A file is projects' kind: core handles a file as any item with `insert`
  // text or a kind's own modes (docs/specs/context-picker.md 4).
  it("has no branch on a file kind in the context code", () => {
    const context = (file: string) => /\/(client|ui\/custom)\/|\/context[-.]/.test(file);
    for (const file of filesUnder(join(root, "core")).filter(context)) {
      if (/\.test\.tsx?$/.test(file)) continue;
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\bkind\s*[!=]==?\s*["']file["']/);
    }
  });
});

describe("content width (T-80)", () => {
  it("every centred column takes its width from the one token, not a max-w of its own", () => {
    const files = ["web/src", "core/ui", "features"].flatMap((dir) =>
      filesUnder(join(root, dir)).filter((f) => !f.includes("/components/") && !/\.test\./.test(f)),
    );
    const own: string[] = [];
    for (const file of files) {
      for (const literal of readFileSync(file, "utf8").match(/"[^"\n]*"|`[^`]*`/g) ?? []) {
        const classes = literal.slice(1, -1).split(/\s+/);
        if (!classes.includes("mx-auto")) continue;
        for (const width of classes.filter((c) => /(^|:)max-w-/.test(c)))
          if (!/^max-w-content(-wide)?$/.test(width))
            own.push(`${file.slice(root.length + 1)}: ${width}`);
      }
    }
    expect(own).toEqual([]);
  });
});
