// @vitest-environment happy-dom
// The composer: sending, the / and @ menus by keyboard, images, interrupt.

import { resetChatDrafts } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CommandOption, FileOption } from "../composer.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";

afterEach(() => {
  cleanup();
  resetChatDrafts();
});

const commands: CommandOption[] = [
  {
    name: "compact",
    description: "Compact the conversation",
    argumentHint: "",
    builtin: true,
    skill: false,
  },
  {
    name: "review",
    description: "Review a pull request",
    argumentHint: "",
    builtin: true,
    skill: true,
  },
  { name: "deploy", description: "Ship it", argumentHint: "<env>", builtin: false, skill: true },
];

function setup(props: Partial<ComposerProps> = {}) {
  const onSend = vi.fn<ComposerProps["onSend"]>();
  render(
    <TooltipProvider>
      <Composer onSend={onSend} {...props} />
    </TooltipProvider>,
  );
  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(box, { target: { value } });
  const key = (k: string, extra: Record<string, unknown> = {}) =>
    fireEvent.keyDown(box, { key: k, ...extra });
  return { onSend, box, type, key };
}

describe("Composer", () => {
  it("sends on Enter, adds a line on Shift+Enter, and clears", () => {
    const { onSend, box, type, key } = setup();
    type("hello");
    key("Enter", { shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("hello", []);
    expect(box.value).toBe("");
  });

  it("lets runCommand take a message, leaving its text and the images in the box", async () => {
    const runCommand = vi.fn((text: string) => (text.startsWith("/mcp") ? text.slice(5) : null));
    const { onSend, box, type, key } = setup({ runCommand });
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
      type: "image/png",
    });
    fireEvent.paste(box, { clipboardData: { files: [png] } });
    await screen.findByRole("img", { name: "shot.png" });
    type("/mcp then this");
    key("Enter");
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("then this");
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("then this", [
      { name: "shot.png", mediaType: "image/png", data: "iVBORw==" },
    ]);
  });

  it("puts the text back when the send fails", async () => {
    const { onSend, box, type, key } = setup();
    onSend.mockRejectedValueOnce(new Error("offline"));
    type("keep me");
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("keep me", []);
    await waitFor(() => expect(box.value).toBe("keep me"));
  });

  it("is disabled while sending", () => {
    const { box } = setup({ sending: true });
    expect(box.disabled).toBe(true);
  });

  it("keeps the box open while Claude works and offers Interrupt (Esc) and Stop", () => {
    const onInterrupt = vi.fn();
    const onStop = vi.fn();
    const { onSend, box, type, key } = setup({ working: true, onInterrupt, onStop });
    expect(screen.getByText("Claude is working…")).toBeTruthy();
    expect(box.disabled).toBe(false);
    type("one more thing");
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("one more thing", []);
    key("Escape");
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Interrupt/ }));
    expect(onInterrupt).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Stop session" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("opens the / menu, filters it, and inserts the chosen command by keyboard", async () => {
    const loadCommands = vi.fn(async () => commands);
    const { onSend, box, type, key } = setup({ loadCommands });
    type("/");
    await screen.findByRole("option", { name: /compact/ });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    type("/re");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    type("/");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(3));
    key("ArrowDown");
    key("ArrowDown");
    key("Enter");
    expect(box.value).toBe("/deploy ");
    // The menu is closed: Enter now sends.
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    type("/deploy staging");
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("/deploy staging", []);
  });

  it("offers skills after a / mid-message and writes the pick at that /", async () => {
    const { box, type, key } = setup({ loadCommands: async () => commands });
    type("check this with /");
    await screen.findByRole("option", { name: /review/ });
    // /compact runs only at the start of a message: not offered here.
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByRole("option", { name: /compact/ })).toBeNull();
    type("check this with /comp");
    expect(
      await screen.findByText("No matching skill. Commands run only at the start of a message."),
    ).toBeTruthy();
    type("check this with /re");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    key("Enter");
    expect(box.value).toBe("check this with /review ");
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  });

  it("stays shut for paths and URLs, and closes once a / can't be a name", async () => {
    const { type } = setup({ loadCommands: async () => commands });
    type("see and/or https://x.dev src/app.ts");
    type("save to /");
    await screen.findAllByRole("option");
    type("save to /tmp/");
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    type("see and/or");
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
  });

  it("closes a menu on Esc without sending or interrupting", async () => {
    const onInterrupt = vi.fn();
    const { onSend, type, key } = setup({
      loadCommands: async () => commands,
      working: true,
      onInterrupt,
    });
    type("/");
    await screen.findAllByRole("option");
    key("Escape");
    await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
    expect(onInterrupt).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("finds files after @ and inserts the path", async () => {
    const files: FileOption[] = [
      { path: "src/", kind: "dir" },
      { path: "src/parser.ts", kind: "file" },
    ];
    const searchFiles = vi.fn(async () => files);
    const { box, type, key } = setup({ searchFiles });
    type("fix @pars");
    await screen.findByRole("option", { name: /parser\.ts/ });
    expect(searchFiles).toHaveBeenLastCalledWith("pars");
    key("ArrowUp"); // wraps to the last
    key("Tab");
    expect(box.value).toBe("fix @src/parser.ts ");
  });

  it("takes pasted images, shows them with remove, and sends them", async () => {
    const { onSend, type, key, box } = setup();
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
      type: "image/png",
    });
    const text = new File(["hi"], "notes.txt", { type: "text/plain" });
    fireEvent.paste(box, { clipboardData: { files: [png, text] } });
    await screen.findByRole("img", { name: "shot.png" });
    type("What is this?");
    key("Enter");
    expect(onSend).toHaveBeenCalledWith("What is this?", [
      { name: "shot.png", mediaType: "image/png", data: "iVBORw==" },
    ]);
    expect(screen.queryByRole("img", { name: "shot.png" })).toBeNull();
  });

  it("keeps an unsent draft for its chat across unmount, apart per chat, cleared by a send", async () => {
    const one = { kind: "session" as const, id: "s1" };
    const first = setup({ chat: one });
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
      type: "image/png",
    });
    fireEvent.paste(first.box, { clipboardData: { files: [png] } });
    await screen.findByRole("img", { name: "shot.png" });
    first.type("half written");
    cleanup();

    // Another chat starts empty.
    const other = setup({ chat: { kind: "session", id: "s2" } });
    expect(other.box.value).toBe("");
    expect(screen.queryByRole("img", { name: "shot.png" })).toBeNull();
    cleanup();

    // Back to the first: text and image are there, and a send clears them.
    const back = setup({ chat: one });
    expect(back.box.value).toBe("half written");
    await screen.findByRole("img", { name: "shot.png" });
    back.key("Enter");
    expect(back.onSend).toHaveBeenCalled();
    cleanup();
    const again = setup({ chat: one });
    expect(again.box.value).toBe("");
    expect(screen.queryByRole("img", { name: "shot.png" })).toBeNull();
  });

  it("removes an image before sending, and says why a file can't go", async () => {
    const { box } = setup();
    const png = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const pdf = new File(["%PDF"], "doc.pdf", { type: "image/tiff" });
    fireEvent.drop(box.parentElement!.parentElement!, {
      dataTransfer: { files: [png, pdf], types: ["Files"] },
    });
    await screen.findByRole("img", { name: "a.png" });
    expect(screen.getByRole("alert").textContent).toMatch(/doc\.pdf isn't a PNG/);
    fireEvent.click(screen.getByRole("button", { name: "Remove a.png" }));
    expect(screen.queryByRole("img", { name: "a.png" })).toBeNull();
  });

  it("takes a dropped file of any type as a copy beside images, sends both, and keeps them if the send fails", async () => {
    const { onSend, box, key } = setup({ files: true });
    onSend.mockRejectedValueOnce(new Error("offline"));
    const md = new File(["# acme"], "notes.md", { type: "text/markdown" });
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
      type: "image/png",
    });
    fireEvent.drop(box.parentElement!.parentElement!, {
      dataTransfer: { files: [md, png], types: ["Files"] },
    });
    await screen.findByRole("img", { name: "shot.png" });
    expect(screen.getByLabelText(/^notes\.md, 6 B, copy\. dev-hub keeps a copy/)).toBeTruthy();
    key("Enter");
    expect(onSend).toHaveBeenCalledWith(
      "",
      [{ name: "shot.png", mediaType: "image/png", data: "iVBORw==" }],
      [{ name: "notes.md", data: "IyBhY21l" }],
    );
    // A failed send puts the file back.
    await screen.findByRole("button", { name: "Remove notes.md" });
  });
});
