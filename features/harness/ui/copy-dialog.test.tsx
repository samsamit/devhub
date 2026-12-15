// @vitest-environment happy-dom
// The copy dialog: after a refusal Copy stays off for the project that refused
// and choosing another project clears it; Move sends library.move between the
// places the item can go.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { CopyDialog } from "./CopyDialog.tsx";
import type { HarnessFile } from "./types.ts";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
}));

afterEach(() => {
  cleanup();
  callVerb.mockReset();
});

const projects = [
  { id: "a", name: "billing-api", path: "/p/billing-api" },
  { id: "b", name: "web-storefront", path: "/p/web-storefront" },
];
const file = { kind: "skill", name: "review-pr", path: "/lib/skills/review-pr/SKILL.md" };

it("keeps Copy off for the project that refused and clears the refusal on another", async () => {
  callVerb.mockRejectedValue(new Error("the project already has a skill named review-pr"));
  render(
    <CopyDialog
      target={{ file: file as HarnessFile, name: "review-pr", from: "library" }}
      projects={projects}
      projectId="a"
      places={{ library: true, personal: true }}
      onClose={() => {}}
      onCopied={() => {}}
    />,
  );
  const copy = screen.getByRole("button", { name: "Copy" });
  fireEvent.click(copy);
  expect(await screen.findByText(/already has a skill named review-pr/)).toBeTruthy();
  expect(copy.hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Project"), { target: { value: "b" } });
  expect(screen.queryByText(/already has a skill named review-pr/)).toBeNull();
  expect(copy.hasAttribute("disabled")).toBe(false);
});

it("moves a personal item within the project to a place that is loaded", async () => {
  callVerb.mockResolvedValue({ file: { ...file, scope: "project" } });
  const onCopied = vi.fn();
  render(
    <CopyDialog
      target={{ file: file as HarnessFile, name: "review-pr", from: "personal" }}
      projects={projects}
      projectId="b"
      places={{ library: false, personal: true }}
      onClose={() => {}}
      onCopied={onCopied}
    />,
  );
  // The library is off, so only the project's .claude takes it; no project to choose.
  const to = screen.getByLabelText("To") as HTMLSelectElement;
  expect([...to.options].map((o) => o.value)).toEqual(["project"]);
  expect(screen.queryByLabelText("Project")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await vi.waitFor(() => expect(onCopied).toHaveBeenCalled());
  expect(callVerb).toHaveBeenCalledWith("library.move", {
    projectId: "b",
    kind: "skill",
    name: "review-pr",
    from: "personal",
    to: "project",
  });
});
