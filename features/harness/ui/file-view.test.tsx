// @vitest-environment happy-dom
// The file view's editor with the shared Markdown viewer: the draft survives
// Preview and Code, Save still sends what was read, and frontmatter that
// doesn't parse is called out instead of previewed away.

import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { FileView } from "./FileView.tsx";
import type { HarnessRead } from "./types.ts";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const path = "/work/api/.claude/skills/deploy/SKILL.md";
const content = "---\nname: deploy\ndescription: Ships it\n---\n\n# Deploy\n";
const read: HarnessRead = {
  file: {
    kind: "skill",
    name: "deploy",
    description: "Ships it",
    scope: "project",
    path,
    problems: [],
    shadowedBy: null,
  },
  content,
  frontmatter: { name: "deploy", description: "Ships it" },
  body: "# Deploy\n",
};

beforeEach(() => {
  callVerb.mockImplementation(async (name: string) => {
    if (name === "harness.read") return read;
    if (name === "projects.list")
      return { projects: [{ id: "p1", name: "api", path: "/work/api" }] };
    if (name === "harness.write") return { file: read.file };
    throw new Error(`unexpected verb ${name}`);
  });
});

afterEach(() => {
  cleanup();
  callVerb.mockReset();
});

const open = () =>
  render(
    <TooltipProvider>
      <FileView params={{ projectId: "p1", path, name: "deploy" }} pane="right" />
    </TooltipProvider>,
  );

it("shows the file's preview with its path from the project's name", async () => {
  open();
  const article = await screen.findByRole("article", { name: "SKILL.md, preview" });
  expect(article.querySelector("h1")?.textContent).toBe("Deploy");
  expect(await screen.findByText("api/.claude/skills/deploy/SKILL.md")).toBeTruthy();
});

it("keeps the draft across Preview and Code, and saves it against what was read", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const box = screen.getByRole("textbox", { name: "Text of SKILL.md" });
  const draft = content.replace("# Deploy", "# Deploy now");
  fireEvent.change(box, { target: { value: draft } });

  fireEvent.click(screen.getByRole("radio", { name: "Preview" }));
  expect(screen.getByRole("article").querySelector("h1")?.textContent).toBe("Deploy now");
  fireEvent.click(screen.getByRole("radio", { name: "Code" }));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(draft);

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() =>
    expect(callVerb).toHaveBeenCalledWith("harness.write", {
      projectId: "p1",
      path,
      content: draft,
      previous: content,
    }),
  );
});

it("says when the draft's frontmatter doesn't parse, and previews the whole text", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "---\nname: [broken\n---\n\nBody\n" },
  });
  expect(screen.getByText(/Frontmatter is not valid YAML/)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Preview" }));
  expect(screen.getByRole("article").textContent).toContain("name: [broken");
});

it("offers Close for a file that is gone, its path written from the project's name", async () => {
  const closeView = vi.spyOn(await import("@dev-hub/core/client"), "closeView");
  callVerb.mockImplementation(async (name: string) => {
    if (name === "projects.list")
      return { projects: [{ id: "p1", name: "api", path: "/work/api" }] };
    throw new Error(
      `${path} is not among this project's skills, agents and rules (harness.list lists them); it may have been moved or deleted`,
    );
  });
  open();
  expect(
    await screen.findByText(
      "api/.claude/skills/deploy/SKILL.md is not among this project's skills, agents and rules; it may have been moved or deleted.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(closeView).toHaveBeenCalledWith("right", { replace: true });
});
