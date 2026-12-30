// @vitest-environment happy-dom
// The room's composer: who a message goes to (docs/specs/room-one-chat.md 5.3)
// and its attached context (docs/specs/context-picker.md 1, 2).

import {
  getSettings,
  matchOptions,
  pickable,
  projectSettingsItem,
  resetChatDrafts,
  SETTINGS_PROJECT_SETTINGS,
  setContextKinds,
  setControls,
  type ContextOption,
} from "@dev-hub/core/client";
import { Button, TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UsersIcon } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";
import { RoomComposer } from "./RoomComposer.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("../../../core/client/call-verb.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callVerb,
}));

const room = {
  id: "r1",
  projectId: "p1",
  title: "Dunning",
  goal: "g",
  status: "open",
  members: [
    { name: "lead", role: "lead", sessionId: "s0" },
    { name: "edge-cases", role: "r", sessionId: "s1" },
    { name: "planner", role: "r", sessionId: "s2" },
    { name: "old", role: "r", sessionId: "s3", removedAt: "2026-12-15T09:00:00Z" },
  ],
} as unknown as Room;
const options: ContextOption[] = [
  { kind: "room", target: "r2", params: { project: "p1" }, title: "Release room" },
];
let posts: { to: string; text: string }[] = [];
/** Contexts recorded as this chat's: what "changes" counts from. */
let recorded = 0;
let tokens = 200;

beforeEach(() => {
  resetChatDrafts();
  localStorage.clear();
  posts = [];
  recorded = 0;
  tokens = 200;
  setContextKinds([
    { kind: "room", label: "Rooms", icon: UsersIcon, search: (q) => matchOptions(options, q) },
  ]);
  callVerb.mockImplementation(async (name: string, input: any) => {
    if (name === "projects.files") return { files: [] };
    if (name === "hub.context") {
      if (input.sending) recorded++;
      return {
        text: "<context>r2</context>",
        items: input.items.map((i: object) => ({ ...i, title: "Release room", tokens })),
      };
    }
    if (name === "rooms.post") {
      posts.push(input);
      if (input.text.startsWith("fail")) throw new Error("offline");
      return {};
    }
    throw new Error(`unexpected ${name}`);
  });
});
afterEach(() => {
  cleanup();
  setContextKinds([]);
  setControls(new Map());
  callVerb.mockReset();
});

function setup(of: Room = room) {
  render(
    <TooltipProvider>
      <RoomComposer room={of} />
    </TooltipProvider>,
  );
  const box = screen.getByRole("combobox") as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(box, { target: { value } });
  const key = (k: string, extra: object = {}) => fireEvent.keyDown(box, { key: k, ...extra });
  return { box, type, key };
}

it("adds an item picked after @ and posts its block with the message", async () => {
  const { box, type, key } = setup();
  type("see @rel");
  await screen.findByRole("option", { name: /Release room/ });
  key("Enter");
  expect(box.value).toBe("see ");
  await screen.findByRole("button", { name: "Remove Release room" });
  type("see this");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(posts).toEqual([expect.objectContaining({ text: "see this\n\n<context>r2</context>" })]),
  );
  await waitFor(() => expect(box.value).toBe(""));
  expect(screen.queryByRole("button", { name: "Remove Release room" })).toBeNull();
});

it("picks items on the page while Context is on, and a post ends it", async () => {
  render(<Button {...pickable(options[0]!)}>Release room in the sidebar</Button>);
  render(
    <Button
      {...pickable({
        kind: "file",
        target: "notes.md",
        params: { project: "p1" },
        title: "notes.md",
        insert: "@notes.md",
      })}
    >
      notes.md
    </Button>,
  );
  const { box, type } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Pick context" }));
  expect(screen.getByRole("button", { name: "Picking context, Esc to finish" })).toBeTruthy();
  fireEvent.click(screen.getByText("Release room in the sidebar"));
  await screen.findByRole("button", { name: "Remove Release room" });
  fireEvent.click(screen.getByText("notes.md"));
  expect(box.value).toBe("@notes.md ");
  type("see this");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByRole("button", { name: "Pick context" })).toBeTruthy();
  await waitFor(() =>
    expect(posts).toEqual([expect.objectContaining({ text: "see this\n\n<context>r2</context>" })]),
  );
});

it("puts the chips back when the post fails", async () => {
  const { type, key } = setup();
  type("@rel");
  await screen.findByRole("option", { name: /Release room/ });
  key("Enter");
  type("fail please");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await screen.findByText(/offline/i);
  expect(screen.getByRole("button", { name: "Remove Release room" })).toBeTruthy();
});

it("asks before posting over 20k tokens of context", async () => {
  tokens = 25_000;
  const { type, key } = setup();
  type("@rel");
  await screen.findByRole("option", { name: /Release room/ });
  key("Enter");
  await screen.findByRole("button", { name: /Brief, about 25k tokens/ });
  type("big");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Send anyway" });
  expect(posts).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
  await waitFor(() => expect(posts).toHaveLength(1));
});

const recipient = () => screen.getByRole("button", { name: /^To / });
const openRecipients = async () => {
  fireEvent.pointerDown(recipient(), { button: 0, ctrlKey: false, pointerType: "mouse" });
  return await screen.findAllByRole("menuitemradio");
};

it("goes to the lead, to one member for one message, and back to the lead", async () => {
  const { box, type, key } = setup();
  expect(recipient().textContent).toContain("To lead");
  const names = (await openRecipients()).map((o) => o.textContent);
  expect(names.map((n) => n!.replace(/^[A-Z]{2}/, ""))).toEqual([
    "lead",
    "edge-cases",
    "planner",
    "EveryoneA turn for each of 3, the lead too",
  ]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /planner/ }));
  expect(recipient().textContent).toContain("To planner");
  type("go");
  key("Enter", { shiftKey: true });
  expect(posts).toEqual([]);
  key("Enter");
  await waitFor(() =>
    expect(posts).toEqual([expect.objectContaining({ to: "planner", text: "go" })]),
  );
  await waitFor(() => expect(recipient().textContent).toContain("To lead"));
  expect(box.value).toBe("");
  type("and you");
  key("Enter");
  await waitFor(() => expect(posts.at(-1)).toMatchObject({ to: "lead", text: "and you" }));
});

it("picks a member after @, above the context results, by any part of its name", async () => {
  const { box, type, key } = setup();
  type("@");
  await screen.findByRole("option", { name: /Release room/ });
  expect(screen.getAllByRole("option").map((o) => o.textContent!.replace(/^[A-Z]{2}/, ""))).toEqual(
    ["edge-cases", "planner", expect.stringContaining("Release room")],
  );
  type("@cas");
  expect(await screen.findByRole("option", { name: /edge-cases/ })).toBeTruthy();
  key("Enter");
  expect(box.value).toBe("");
  expect(recipient().textContent).toContain("To edge-cases");
  // Within a sentence the name stays one of its words.
  type("ask @plan");
  key("Enter");
  expect(box.value).toBe("ask @planner ");
  expect(recipient().textContent).toContain("To planner");
});

it.each([
  ["@planner ", "planner", ""],
  ["@planner why not?", "planner", "why not?"],
  ["@everyone ", "everyone", ""],
  ["@all stop", "everyone", "stop"],
  ["@nobody hi", "lead", "@nobody hi"],
  ["hi @planner you", "lead", "hi @planner you"],
])("asks the one a message starts with, typed or pasted: %j", (text, to, left) => {
  const { box, type } = setup();
  type(text);
  expect(recipient().textContent).toContain(`To ${to}`);
  expect(box.value).toBe(left);
});

it("offers everyone after @e…, with what it costs, and posts to all", async () => {
  const { type, key } = setup();
  type("@every");
  await screen.findByRole("option", { name: /Everyone.*A turn for each of 3, the lead too/ });
  key("Enter");
  type("stop");
  key("Enter");
  await waitFor(() => expect(posts).toEqual([expect.objectContaining({ to: "all" })]));
});

it("offers the members again at the next @ after Esc", async () => {
  const { type, key } = setup();
  type("@");
  await screen.findAllByRole("option");
  key("Escape");
  expect(screen.queryByRole("option")).toBeNull();
  type("hi");
  key("Enter");
  await waitFor(() => expect(posts).toHaveLength(1));
  type("@plan");
  expect(await screen.findByRole("option", { name: /planner/ })).toBeTruthy();
});

it("frees the box as it sends: the next message keeps its own recipient, and nothing goes twice", async () => {
  let arrive = () => {};
  const verbs = callVerb.getMockImplementation()!;
  callVerb.mockImplementation(async (name: string, input: unknown) => {
    const result = await verbs(name, input);
    if (name === "rooms.post") await new Promise<void>((resolve) => (arrive = resolve));
    return result;
  });
  const first = setup();
  first.type("hello");
  first.key("Enter");
  await waitFor(() => expect(posts).toHaveLength(1));
  // The view replaced while it goes out: nothing is left to send again.
  cleanup();
  const { box, type } = setup();
  expect(box.value).toBe("");
  type("@planner second");
  await act(async () => arrive());
  expect(box.value).toBe("second");
  expect(recipient().textContent).toContain("To planner");
});

it("gives the text and recipient back when the post fails, and drops one who left", async () => {
  const { box, type, key } = setup();
  type("@planner ");
  type("fail please");
  key("Enter");
  await screen.findByText(/offline/i);
  expect(recipient().textContent).toContain("To planner");
  expect(box.value).toBe("fail please");
  cleanup();
  // The draft comes back whole: whom it is for, and why it wasn't sent.
  setup();
  expect(screen.getByText(/offline/i)).toBeTruthy();
  expect(recipient().textContent).toContain("To planner");
  cleanup();
  setup({
    ...room,
    members: room.members.map((m) => (m.name === "planner" ? { ...m, removedAt: "x" } : m)),
  } as Room);
  expect(recipient().textContent).toContain("To lead");
});

it("goes to everyone in a room with no lead of its own", () => {
  setup({ ...room, members: room.members.filter((m) => m.name !== "lead") } as Room);
  expect(recipient().textContent).toContain("To everyone");
});

it("offers the lead's model while the message goes to the lead", () => {
  setControls(
    new Map([
      [
        "session",
        {
          on: "session",
          Control: (p) => (
            <Button onClick={() => p.onError!("refused")}>{`${p.whose} runs ${p.id}`}</Button>
          ),
        },
      ],
    ]),
  );
  const { type } = setup();
  fireEvent.click(screen.getByText("The lead runs s0"));
  // Outside the box, which is dimmed while it is empty.
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("refused");
  expect(alert.closest("[data-slot=input-group]")).toBeNull();
  type("@planner hi");
  expect(screen.queryByText(/runs/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("records attached context as sent for the lead and everyone, not for one member", async () => {
  const { type, key } = setup();
  const attach = async () => {
    type("@rel");
    await screen.findByRole("option", { name: /Release room/ });
    key("Enter");
    await screen.findByRole("button", { name: "Remove Release room" });
  };
  await attach();
  type("one");
  key("Enter");
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(recorded).toBe(1);
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull());
  await attach();
  type("@planner ");
  type("two");
  key("Enter");
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts.map((p) => p.to)).toEqual(["lead", "planner"]);
  expect(recorded).toBe(1);
});

it("keeps the unsent post and its picked item when the room view is replaced, until sent", async () => {
  const first = setup();
  first.type("see @rel");
  await screen.findByRole("option", { name: /Release room/ });
  first.key("Enter");
  await screen.findByRole("button", { name: "Remove Release room" });
  first.type("draft post");
  cleanup();

  const back = setup();
  expect(back.box.value).toBe("draft post");
  expect(screen.getByRole("button", { name: "Remove Release room" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await waitFor(() => expect(back.box.value).toBe(""));
  cleanup();

  const after = setup();
  expect(after.box.value).toBe("");
  expect(screen.queryByRole("button", { name: "Remove Release room" })).toBeNull();
});

it("opens the room's project's MCP servers for /mcp, keeping what followed and the context", async () => {
  const { box, type, key } = setup();
  type("see @rel");
  await screen.findByRole("option", { name: /Release room/ });
  key("Enter");
  type("/mcp acme");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(posts).toEqual([]);
  expect(box.value).toBe("acme");
  expect(screen.getByRole("button", { name: "Remove Release room" })).toBeTruthy();
  expect(getSettings()).toEqual({
    open: true,
    page: SETTINGS_PROJECT_SETTINGS,
    item: projectSettingsItem("p1", "sessions.mcp"),
  });
  type("/mcpx");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(posts).toEqual([expect.objectContaining({ text: expect.stringMatching(/^\/mcpx/) })]),
  );
});

it("takes dropped images and files, posts them with the message, and keeps them when it fails (T-123)", async () => {
  const { box, type, key } = setup();
  const md = new File(["# acme"], "notes.md", { type: "text/markdown" });
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
    type: "image/png",
  });
  fireEvent.drop(box.closest("[data-slot=input-group]")!.parentElement!, {
    dataTransfer: { files: [md, png], types: ["Files"] },
  });
  await screen.findByRole("img", { name: "shot.png" });
  expect(screen.getByLabelText(/^notes\.md, 6 B, copy\. Each member/)).toBeTruthy();
  type("fail now");
  key("Enter");
  await waitFor(() =>
    expect(posts).toEqual([
      expect.objectContaining({
        to: "lead",
        text: "fail now",
        attachments: [{ name: "shot.png", mediaType: "image/png", data: "iVBORw==" }],
        files: [{ name: "notes.md", data: "IyBhY21l" }],
      }),
    ]),
  );
  // The failed post gives the text, the image and the file back.
  await screen.findByRole("button", { name: "Remove notes.md" });
  expect(screen.getByRole("img", { name: "shot.png" })).toBeTruthy();
  expect(box.value).toBe("fail now");
});

it("posts a pasted image alone, with no text (T-123)", async () => {
  const { box, key } = setup();
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", {
    type: "image/png",
  });
  fireEvent.paste(box, { clipboardData: { files: [png] } });
  await screen.findByRole("img", { name: "shot.png" });
  key("Enter");
  await waitFor(() =>
    expect(posts).toEqual([
      expect.objectContaining({
        text: "",
        attachments: [{ name: "shot.png", mediaType: "image/png", data: "iVBORw==" }],
      }),
    ]),
  );
});
