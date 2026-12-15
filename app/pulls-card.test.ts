// pulls' default card items (T-46, pr-attention.md 2) checked by tickets' own card rules, as
// core applies them through hub.customisations: an entry the check refuses would be dropped
// from the default silently. GitHub is the fake. Runs only while both features are installed.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Feature } from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery, fakeCatalog } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createHub, installedNames, loadFeatures } from "./hub.ts";

const names = installedNames();
const both = ["projects", "sessions", "tickets", "pulls"].every((n) => names.includes(n));

afterEach(() => vi.unstubAllEnvs());

it.runIf(both)(
  "tickets' card keeps every default item pulls adds: four attention badges, then the PR chip",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "dev-hub-pulls-card-"));
    vi.stubEnv("DEV_HUB_HOME", home);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
    const { fakeGitHub } = (await import("@dev-hub/feature-pulls/fake-gh" as string)) as {
      fakeGitHub: () => { gh: unknown };
    };
    const { createPullsFeature } = (await import("@dev-hub/feature-pulls" as string)) as {
      createPullsFeature: (o: { gh: unknown }) => Feature;
    };
    const others = await loadFeatures(["projects", "tickets"]);
    const featuresFile = join(home, "default.json");
    writeFileSync(featuresFile, '{ "enabled": ["projects", "sessions", "tickets", "pulls"] }');
    const h = await createHub({
      dbPath: ":memory:",
      featuresFile,
      enabledFile: join(home, "features.json"),
      installed: [
        ...others,
        createSessionsFeature({
          query: createFakeQuery(fakeCatalog, { email: "a@example.com" } as never).query,
          claudePath: () => "/bin/claude",
        }),
        createPullsFeature({ gh: fakeGitHub().gh }),
      ],
    });
    const call = (name: string, input: unknown) => {
      const verb = h.registry.verbs.get(name)!;
      return verb.run(verb.input.parse(input), { db: h.db, emit: h.bus.emit }) as Promise<any>;
    };
    const work = join(home, "work");
    mkdirSync(work);
    const { project } = await call("projects.add", { path: work });
    const { customisations } = await call("hub.customisations", {
      project: project.id,
      feature: "tickets",
      name: "card",
    });
    const rows = customisations[0].document.rows as Record<string, object[]>[];
    const items = rows.flatMap((r) => [...r.left!, ...r.center!, ...r.right!]) as {
      part: string;
      when?: { is?: string }[];
    }[];
    const ours = items.filter((i) => i.part.startsWith("field.pulls.") || i.part === "pulls.pr");
    expect(ours.map((i) => [i.part, i.when?.[0]?.is ?? null])).toEqual([
      ["field.pulls.attention", "review requested"],
      ["field.pulls.attention", "changes requested"],
      ["field.pulls.attention", "checks failing"],
      ["field.pulls.attention", "ready to merge"],
      ["pulls.pr", null],
    ]);
    await h.stop();
  },
);
