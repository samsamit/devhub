// @vitest-environment happy-dom
// "Continue here": the copy is titled apart from the original, and the
// original leaves the project's outside list.

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ExternalSession, SessionSummary } from "../chat.ts";
import {
  adoptExternal,
  continuedTitle,
  goneFrom,
  refreshExternal,
  useExternalList,
} from "./external-data.ts";

const hub = vi.hoisted(() => ({
  verbs: new Map<string, (input: unknown) => Promise<unknown>>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) =>
      hub.verbs.get(name)?.(input) ?? Promise.reject(new Error(`no ${name}`)),
  };
});

afterEach(() => hub.verbs.clear());

const copy = (title: string) =>
  ({
    id: "copy",
    claudeSessionId: "fork",
    projectId: "p1",
    parentId: null,
    kind: "session",
    title,
    status: "idle",
    updatedAt: "t",
  }) as SessionSummary;

const outside = (claudeSessionId: string) =>
  ({ claudeSessionId, projectId: "p1", title: claudeSessionId }) as ExternalSession;

describe("continuing an outside session", () => {
  it("titles the copy apart from the original", () => {
    expect(continuedTitle("Fix the bug")).toBe("Fix the bug (continued)");
    expect(continuedTitle("Fix the bug (continued)")).toBe("Fix the bug (continued)");
  });

  it("renames the copy and drops the original from the list, also on a refresh", async () => {
    hub.verbs.set("sessions.external", async () => ({
      sessions: [outside("orig"), outside("other")],
    }));
    const { result } = renderHook(() => useExternalList("p1"));
    act(() => refreshExternal("p1"));
    await waitFor(() => expect(result.current.ids).toEqual(["orig", "other"]));

    const rename = vi.fn(async (input: unknown) => ({
      session: copy((input as { title: string }).title),
    }));
    hub.verbs.set("sessions.adopt", async () => ({ session: copy("Fix the bug") }));
    hub.verbs.set("sessions.rename", rename);
    const session = await act(() => adoptExternal("p1", "orig"));
    expect(rename).toHaveBeenCalledWith({ id: "copy", title: "Fix the bug (continued)" });
    expect(session.title).toBe("Fix the bug (continued)");
    expect(result.current.ids).toEqual(["other"]);

    // The hub still lists the original; this page leaves it out.
    act(() => refreshExternal("p1"));
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.ids).toEqual(["other"]);
  });
});

describe("an outside session that is gone", () => {
  it("tells a removed transcript or project from a failure worth retrying", () => {
    expect(goneFrom('there is no Claude Code session "abc" in the project\'s folder')).toBe(
      "transcript",
    );
    expect(goneFrom('there is no project with id "p9"')).toBe("project");
    expect(goneFrom("Can't reach the dev-hub server. Is it running?")).toBeUndefined();
  });
});
