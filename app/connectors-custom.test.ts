// A Custom connection end to end (docs/specs/connectors.md 9, 12.3): the
// sample command over a tasks file, made by the person in Settings, brings its
// tasks in as tickets through the same engine and mapping as Linear, takes a
// title and a state back, detaches a removed task at the next poll, and stops
// when its file changes until the person confirms it.

import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanUp, linearHub, linearInstalled, MINUTE } from "./connectors-harness.ts";

afterEach(cleanUp);

type Task = { n: number; text: string; done: boolean; tags?: string[]; notes?: string };

async function customHub(tasks: Task[]) {
  const h = await linearHub();
  // Copied, so a test may change the command's file without touching the repo's sample.
  const sample = createRequire(import.meta.url).resolve("@dev-hub/feature-connectors/tasks-source");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-tasks-")));
  const command = join(dir, "tasks-source.mjs");
  writeFileSync(command, readFileSync(sample), { mode: 0o755 });
  const file = join(dir, "tasks.json");
  const write = (all: Task[]) => writeFileSync(file, JSON.stringify({ tasks: all }));
  const read = () => (JSON.parse(readFileSync(file, "utf8")) as { tasks: Task[] }).tasks;
  write(tasks);
  const { connection, targets } = await h.call<{
    connection: { id: string; label: string; writes: string[]; rule: { name: string }[] };
    targets: { id: string }[];
  }>("connectors.add", { kind: "custom", values: { command, args: ["--file", file] } });
  return { h, command, file, write, read, connection, targets };
}

describe.skipIf(!linearInstalled)("connectors: a Custom command as a ticket source", () => {
  it("brings the tasks the rule takes in as tickets, with no URL, through the default mapping", async () => {
    const c = await customHub([
      { n: 7, text: "Fix the login timeout", done: false, tags: ["auth"], notes: "Safari." },
      { n: 8, text: "Write the docs", done: false, tags: ["docs"] },
      { n: 9, text: "Shipped already", done: true, tags: ["auth"] },
    ]);
    expect(c.connection).toMatchObject({ label: "Tasks", writes: ["title", "state"] });
    expect(c.connection.rule.map((f) => f.name)).toEqual(["tag"]);
    const { link } = await c.h.call<{ link: { tickets: number; label: string } }>(
      "connectors.link",
      {
        projectId: c.h.projectId,
        connectionId: c.connection.id,
        target: c.targets[0]!.id,
        rule: { tag: "auth" },
      },
    );
    expect(link).toMatchObject({ tickets: 1, label: "Tasks" });
    const ticket = await c.h.ticket("TODO-7");
    expect(ticket).toMatchObject({ title: "Fix the login timeout", state: "open" });
    expect(ticket.source).toMatchObject({ feature: "connectors", label: "Tasks", key: "TODO-7" });
    expect(ticket.source).not.toHaveProperty("url");
    // The catalogue came from the samples: the mapping may pick the task's own names.
    const { customisations } = await c.h.call<{
      customisations: { picks: Record<string, string[]> }[];
    }>("hub.customisations", { project: c.h.projectId, feature: "connectors", name: "mapping" });
    expect(customisations[0]!.picks["links.from"]).toEqual(
      expect.arrayContaining(["title", "state.name", "n", "text", "tags", "notes"]),
    );
  });

  it("sends a title and a state back to the file, and detaches a removed task at the next poll", async () => {
    const c = await customHub([
      { n: 1, text: "One", done: false },
      { n: 2, text: "Two", done: false },
    ]);
    await c.h.call("connectors.link", {
      projectId: c.h.projectId,
      connectionId: c.connection.id,
      target: c.targets[0]!.id,
    });
    await c.h.call("tickets.update", {
      projectId: c.h.projectId,
      ticketId: "TODO-1",
      title: "One, renamed",
    });
    expect(c.read()[0]!.text).toBe("One, renamed");
    expect((await c.h.ticket("TODO-1")).title).toBe("One, renamed");
    c.write(c.read().filter((t) => t.n !== 2));
    await c.h.poll(5 * MINUTE);
    expect((await c.h.ticket("TODO-2")).source).toMatchObject({
      live: false,
      note: "No longer in Tasks",
    });
  });

  it("stops when the command's file changes, until the person confirms it", async () => {
    const c = await customHub([{ n: 1, text: "One", done: false }]);
    await c.h.call("connectors.link", {
      projectId: c.h.projectId,
      connectionId: c.connection.id,
      target: c.targets[0]!.id,
    });
    appendFileSync(c.command, "\n// changed by someone\n");
    c.write([{ n: 1, text: "One, edited", done: false }]);
    await c.h.poll(5 * MINUTE);
    expect(await c.h.connection()).toMatchObject({
      errorKind: "key",
      error: expect.stringMatching(/command changed/),
    });
    const { connections } = await c.h.call<{ connections: { state: string }[] }>(
      "connectors.connections",
      {},
    );
    expect(connections[0]!.state).toBe("changed");
    // Agents can never set or confirm a command.
    for (const [verb, input] of [
      ["connectors.edit", { id: c.connection.id }],
      ["connectors.add", { kind: "custom", values: { command: c.command } }],
      ["connectors.remove", { id: c.connection.id }],
    ] as const) {
      await expect(c.h.agent.call!(verb, input)).rejects.toThrow(/user's|agents can't/);
    }
    // A new name alone confirms nothing: the changed file still stops it.
    await c.h.call("connectors.edit", { id: c.connection.id, label: "Infra tasks" });
    await c.h.poll(5 * MINUTE);
    expect(await c.h.connection()).toMatchObject({ errorKind: "key" });
    await c.h.call("connectors.edit", { id: c.connection.id });
    await vi.waitFor(async () => expect((await c.h.ticket("TODO-1")).title).toBe("One, edited"));
  });
});
