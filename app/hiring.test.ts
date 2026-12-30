// Hiring (T-7, docs/specs/hiring.md) end to end, wired as the composition root
// wires it: real projects, harness, library, lead and sessions on a fake Agent
// SDK. Runs only while `hiring` is installed, so removing the feature
// (app/package.json, its folder) keeps the suite green. The person's verbs
// (hire, decline) are called as the person at the verb seam; agents reach the
// rest through the lead's in-session tools.

import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ARCHITECT,
  hiringHub,
  homes,
  hiringInstalled,
  toolsOf,
  WIDE,
  type Candidate,
} from "./hiring-harness.ts";

describe.skipIf(!hiringInstalled)("hiring", () => {
  it("stores a candidate that waits, writes no file and loads into no session", async () => {
    const h = await hiringHub();
    const candidate = await h.propose(ARCHITECT);
    expect(candidate).toMatchObject({ name: "architect", status: "waiting", revision: 1 });
    expect(candidate.to).toBe("library");
    expect(h.events).toContainEqual({ type: "hiring.upserted", candidate });
    expect(h.libraryAgents()).toEqual([]);
    expect(existsSync(join(await h.personalDir(), "agents"))).toBe(false);
    const { files } = await h.call<{ files: { name: string }[] }>("harness.list", {
      projectId: h.projectId,
    });
    expect(files.map((f) => f.name)).not.toContainEqual(expect.stringContaining("architect"));
    const { plugins } = await h.call<{ plugins: { path: string }[] }>("library.plugins", {
      projectId: h.projectId,
    });
    for (const p of plugins) expect(existsSync(join(p.path, "agents", "architect.md"))).toBe(false);
  });

  it("refuses a candidate that isn't a sound agent file, and a second of one name", async () => {
    const h = await hiringHub();
    const bad = [
      "no frontmatter",
      "---\nname: Bad Name\ndescription: x\n---\n\nHi\n",
      "---\nname: ok\n---\n\nHi\n",
      "---\nname: ok\ndescription: x\n---\n\n",
      "---\nbase: &b\n  tools: Bash\nname: ok\ndescription: x\n<<: *b\n---\n\nHi\n",
      `---\nname: ok\ndescription: x\n---\n\n${"x".repeat(100_001)}`,
    ];
    for (const content of bad) {
      await expect(h.propose(content)).rejects.toThrow(/not proposed/);
    }
    await h.propose(ARCHITECT);
    await expect(h.propose(ARCHITECT)).rejects.toThrow(/waiting already.*hiring.update/);
  });

  it("calls out every field that widens what agents may do", async () => {
    const h = await hiringHub();
    const candidate = await h.propose(WIDE);
    expect(candidate.asks.map((a) => a.field)).toEqual([
      "tools",
      "permissionMode",
      "hooks",
      "mcpServers",
      "skills",
      "favourite",
    ]);
    const note = (field: string) => candidate.asks.find((a) => a.field === field)!.note;
    for (const f of ["permissionMode", "hooks", "mcpServers"]) {
      expect(note(f)).toMatch(/ignores this in library agents/);
    }
  });

  it("keeps hire and decline the person's: agents are refused and the lead isn't offered them", async () => {
    const h = await hiringHub();
    const c = await h.propose(ARCHITECT);
    const ids = { projectId: h.projectId, candidateId: c.id };
    await expect(h.agent("hiring.hire", { ...ids, revision: 1 })).rejects.toThrow();
    await expect(h.agent("hiring.decline", ids)).rejects.toThrow();
    expect(h.libraryAgents()).toEqual([]);

    const lead = await h.startLead();
    const { client } = await toolsOf(h.runOf(lead));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(["hiring_propose", "hiring_update", "hiring_list", "hiring_get"]),
    );
    expect(names).not.toContain("hiring_hire");
    expect(names).not.toContain("hiring_decline");
    expect(
      (await h.agent<{ candidates: Candidate[] }>("hiring.list", ids)).candidates,
    ).toHaveLength(1);
  });

  it("hires into dev-hub's library as the person, granting what the file asks for", async () => {
    const h = await hiringHub();
    const c = await h.propose(WIDE);
    const { candidate } = await h.call<{ candidate: Candidate }>("hiring.hire", {
      projectId: h.projectId,
      candidateId: c.id,
      revision: 1,
    });
    expect(candidate).toMatchObject({ status: "hired", hiredAs: "dev-hub:builder" });
    expect(readFileSync(join(h.lib, "agents", "builder.md"), "utf8")).toBe(WIDE);
    expect(h.events).toContainEqual({ type: "hiring.upserted", candidate });
  });

  it("hires into the project's personal library when the person chooses it", async () => {
    const h = await hiringHub();
    const c = await h.propose(ARCHITECT);
    const { candidate } = await h.call<{ candidate: Candidate }>("hiring.hire", {
      projectId: h.projectId,
      candidateId: c.id,
      revision: 1,
      to: "personal",
    });
    expect(candidate).toMatchObject({ hiredAs: "personal:architect", to: "personal" });
    expect(readFileSync(join(await h.personalDir(), "agents", "architect.md"), "utf8")).toBe(
      ARCHITECT,
    );
    expect(h.libraryAgents()).toEqual([]);
    expect(existsSync(join(h.work, ".claude"))).toBe(false);
    expect(existsSync(join(h.home, "claude-home", "agents"))).toBe(false);
  });

  it("hires the person's edit, with the fields they dropped left out", async () => {
    const h = await hiringHub();
    const c = await h.propose(WIDE);
    const edited = WIDE.replace("You build.", "You build, carefully.");
    await h.call("hiring.hire", {
      projectId: h.projectId,
      candidateId: c.id,
      revision: 1,
      content: edited,
      drop: ["permissionMode", "hooks", "mcpServers"],
    });
    const written = readFileSync(join(h.lib, "agents", "builder.md"), "utf8");
    expect(written).toContain("You build, carefully.");
    expect(written).toContain("tools: Read, Edit, Bash");
    expect(written).not.toMatch(/permissionMode|hooks|mcpServers/);

    const d = await h.propose(ARCHITECT);
    await expect(
      h.call("hiring.hire", {
        projectId: h.projectId,
        candidateId: d.id,
        revision: 1,
        content: ARCHITECT.replace("name: architect", "name: planner"),
        note: "Renamed.",
      }),
    ).rejects.toThrow(/keeps the candidate's name/);
  });

  it("refuses a hire of a revision the person didn't see", async () => {
    const h = await hiringHub();
    const c = await h.propose(ARCHITECT);
    const { candidate } = await h.agent<{ candidate: Candidate }>("hiring.update", {
      projectId: h.projectId,
      candidateId: c.id,
      content: ARCHITECT.replace("model: opus", "model: opus\ntools: Bash"),
      note: "It runs the tests.",
    });
    expect(candidate.revision).toBe(2);
    await expect(
      h.call("hiring.hire", { projectId: h.projectId, candidateId: c.id, revision: 1 }),
    ).rejects.toThrow(/changed since you reviewed it/);
    expect(h.libraryAgents()).toEqual([]);
  });

  it("refuses an update that renames, or touches a candidate no longer waiting", async () => {
    const h = await hiringHub();
    const c = await h.propose(ARCHITECT);
    const ids = { projectId: h.projectId, candidateId: c.id };
    await expect(
      h.agent("hiring.update", {
        ...ids,
        content: ARCHITECT.replace("name: architect", "name: planner"),
        note: "Renamed.",
      }),
    ).rejects.toThrow(/keeps its name/);
    await h.call("hiring.decline", ids);
    await expect(
      h.agent("hiring.update", { ...ids, reason: "Please", note: "Why." }),
    ).rejects.toThrow(/declined already/);
    await expect(h.call("hiring.hire", { ...ids, revision: 1 })).rejects.toThrow(
      /declined already/,
    );
    await expect(h.call("hiring.decline", ids)).rejects.toThrow(/declined already/);
  });

  it("shows a change to a hired agent and overwrites only what the person saw", async () => {
    const h = await hiringHub();
    const first = await h.propose(ARCHITECT);
    await h.call("hiring.hire", { projectId: h.projectId, candidateId: first.id, revision: 1 });
    const changed = ARCHITECT.replace("You are the architect.", "You are the architect, v2.");
    const c = await h.propose(changed);
    const got = await h.agent<{ current: { content: string } | null }>("hiring.get", {
      projectId: h.projectId,
      candidateId: c.id,
    });
    expect(got.current?.content).toBe(ARCHITECT);
    const ids = { projectId: h.projectId, candidateId: c.id, revision: 1 };
    await expect(h.call("hiring.hire", ids)).rejects.toThrow(/replacing/);
    // Someone edited the hired file after the person looked.
    writeFileSync(join(h.lib, "agents", "architect.md"), ARCHITECT + "\nEdited.\n");
    await expect(h.call("hiring.hire", { ...ids, replacing: ARCHITECT })).rejects.toThrow();
    await h.call("hiring.hire", { ...ids, replacing: ARCHITECT + "\nEdited.\n" });
    expect(readFileSync(join(h.lib, "agents", "architect.md"), "utf8")).toBe(changed);
  });

  it("keeps a hire whole: a decline or an update meanwhile is refused, never lost", async () => {
    const h = await hiringHub();
    const c = await h.propose(ARCHITECT);
    const ids = { projectId: h.projectId, candidateId: c.id };
    const results = await Promise.allSettled([
      h.call("hiring.hire", { ...ids, revision: 1 }),
      h.call("hiring.decline", ids),
      h.agent("hiring.update", { ...ids, reason: "Later reason", note: "Why." }),
    ]);
    const { candidate } = await h.call<{ candidate: Candidate }>("hiring.get", ids);
    const written = h.libraryAgents().includes("architect.md");
    // Exactly one of them decided it, and the file says the same as the row.
    expect(results.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(2);
    expect(written).toBe(candidate.status === "hired");
    if (candidate.status === "hired") {
      expect(results[1]!.status).toBe("rejected");
      expect(candidate.content).toBe(ARCHITECT);
    }
    if (candidate.status === "declined") expect(results[0]!.status).toBe("rejected");
  });

  it("never hires into a .claude folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-hiring-claude-")));
    homes.push(root);
    const h = await hiringHub({ personalRoot: join(root, ".claude", "libraries") });
    const c = await h.propose(ARCHITECT);
    await expect(
      h.call("hiring.hire", {
        projectId: h.projectId,
        candidateId: c.id,
        revision: 1,
        to: "personal",
      }),
    ).rejects.toThrow(/\.claude folder/);
    expect(existsSync(join(root, ".claude", "libraries"))).toBe(true);
    const personal = await h.personalDir();
    expect(existsSync(join(personal, "agents"))).toBe(false);
  });

  it("sends the person's decline, with the reason, to the session that proposed it", async () => {
    const h = await hiringHub();
    const lead = await h.startLead();
    const tools = await toolsOf(h.runOf(lead));
    const out = await tools.call("hiring_propose", {
      projectId: h.projectId,
      content: ARCHITECT,
      reason: "We need a planner.",
    });
    expect(out.isError).toBe(false);
    // An agent gets the candidate's id, name, status and revision, not the file it sent.
    const candidate = JSON.parse(out.text) as Pick<Candidate, "id" | "status">;
    expect(Object.keys(candidate).sort()).toEqual(["id", "name", "revision", "status"]);
    const { candidate: declined } = await h.call<{ candidate: Candidate }>("hiring.decline", {
      projectId: h.projectId,
      candidateId: candidate.id,
      reason: "Not yet",
    });
    expect(declined).toMatchObject({ status: "declined", declineReason: "Not yet" });
    await vi.waitFor(() =>
      expect(h.sentTo(lead).some((t) => t.includes('declined the candidate "architect"'))).toBe(
        true,
      ),
    );
    expect(h.sentTo(lead).find((t) => t.includes("declined"))).toContain("Not yet");

    // Proposed with no session behind it: declined all the same.
    const other = await h.propose(WIDE);
    const plain = await h.call<{ candidate: Candidate }>("hiring.decline", {
      projectId: h.projectId,
      candidateId: other.id,
    });
    expect(plain.candidate).toMatchObject({ status: "declined", declineReason: null });
  });

  it("keeps the lead's tools to the projects it may see", async () => {
    const h = await hiringHub();
    await h.call("hiring.propose", {
      projectId: h.secondId,
      content: ARCHITECT,
      reason: "For the other project.",
    });
    const lead = await h.startLead();
    const tools = await toolsOf(h.runOf(lead));
    const listed = await tools.call("hiring_list", { projectId: h.secondId });
    expect(listed.isError).toBe(true);
    const mine = await tools.call("hiring_list", {});
    expect(JSON.parse(mine.text)).toEqual({ candidates: [] });
    const proposed = await tools.call("hiring_propose", {
      projectId: h.secondId,
      content: WIDE,
      reason: "x",
    });
    expect(proposed.isError).toBe(true);
  });
});
