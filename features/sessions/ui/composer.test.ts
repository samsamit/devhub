import { describe, expect, it } from "vite-plus/test";
import { INTERRUPTED_PREFIX, type ChatItem } from "../chat.ts";
import {
  activeTrigger,
  applyCompletion,
  checkImages,
  completionText,
  sortAttachments,
  filterCommands,
  queuedUserIds,
  type CommandOption,
} from "./composer.ts";

describe("activeTrigger", () => {
  it("finds a command at the message's start, after a space or after a new line", () => {
    expect(activeTrigger("/rev", 4)).toEqual({
      kind: "command",
      query: "rev",
      start: 0,
      end: 4,
      atStart: true,
    });
    expect(activeTrigger("  /", 3)).toMatchObject({ kind: "command", query: "", atStart: true });
    expect(activeTrigger("run /rev", 8)).toEqual({
      kind: "command",
      query: "rev",
      start: 4,
      end: 8,
      atStart: false,
    });
    expect(activeTrigger("first line\n/co", 14)).toMatchObject({
      query: "co",
      start: 11,
      atStart: false,
    });
    expect(activeTrigger("a\t/", 3)).toMatchObject({ query: "", start: 2, atStart: false });
    // The caret inside the name: the query stops there, the token runs on.
    expect(activeTrigger("with /code-review then", 8)).toMatchObject({
      query: "co",
      start: 5,
      end: 17,
    });
  });

  it("never opens the command list inside a word, a URL or a path", () => {
    expect(activeTrigger("and/or", 4)).toBeNull();
    expect(activeTrigger("and/or", 6)).toBeNull();
    expect(activeTrigger("see https://example.com/a", 25)).toBeNull();
    expect(activeTrigger("open src/app.ts", 15)).toBeNull();
    expect(activeTrigger("open src/", 9)).toBeNull();
  });

  it("closes the command list once the text can't be a name", () => {
    // A second /, a dot or a space before a pick.
    expect(activeTrigger("save to /tmp/shots", 18)).toBeNull();
    expect(activeTrigger("save to /tmp/", 13)).toBeNull();
    expect(activeTrigger("/usr/bin", 8)).toBeNull();
    expect(activeTrigger("read /etc.conf", 14)).toBeNull();
    expect(activeTrigger("run /review now", 15)).toBeNull();
    expect(activeTrigger("run /review ", 12)).toBeNull();
    // A plugin skill's name keeps it open.
    expect(activeTrigger("use /plugin:skill-a", 19)).toMatchObject({ query: "plugin:skill-a" });
  });

  it("finds a mention at the start of any word, up to the caret", () => {
    expect(activeTrigger("look at @src/pa", 15)).toEqual({
      kind: "mention",
      query: "src/pa",
      start: 8,
      end: 15,
      atStart: false,
    });
    // The caret inside the token: the query stops there, the token runs on.
    expect(activeTrigger("@parser.ts please", 4)).toEqual({
      kind: "mention",
      query: "par",
      start: 0,
      end: 10,
      atStart: true,
    });
    expect(activeTrigger("mail me@example.com", 19)).toBeNull();
    expect(activeTrigger("@first then text", 16)).toBeNull();
  });
});

describe("filterCommands", () => {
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
    {
      name: "pr-review",
      description: "Deep review",
      argumentHint: "<n>",
      builtin: false,
      skill: true,
    },
    { name: "__internal", description: "hidden", argumentHint: "", builtin: true, skill: false },
  ];
  const names = (q: string) => filterCommands(commands, q).map((c) => c.name);

  it("ranks name prefixes, then names, then descriptions", () => {
    expect(names("rev")).toEqual(["review", "pr-review"]);
    expect(names("conversation")).toEqual(["compact"]);
    expect(names("REVIEW")).toEqual(["review", "pr-review"]);
  });

  it("lists everything but internal commands for an empty query", () => {
    expect(names("")).toEqual(["compact", "review", "pr-review"]);
  });

  it("offers only skills past the message's start", () => {
    const mid = (q: string) => filterCommands(commands, q, { skillsOnly: true }).map((c) => c.name);
    expect(mid("")).toEqual(["review", "pr-review"]);
    expect(mid("comp")).toEqual([]);
  });
});

describe("completion", () => {
  it("writes a command with a space after it", () => {
    const trigger = activeTrigger("/rev", 4)!;
    const insert = completionText(trigger, {
      name: "review",
      description: "",
      argumentHint: "",
      builtin: true,
      skill: true,
    });
    expect(applyCompletion("/rev", trigger, insert)).toEqual({ text: "/review ", caret: 8 });
  });

  it("writes a skill mid-message at its /, keeping the text around it", () => {
    const text = "review this with /co and then /pr";
    const trigger = activeTrigger(text, 20)!;
    const insert = completionText(trigger, {
      name: "code-review",
      description: "",
      argumentHint: "",
      builtin: false,
      skill: true,
    });
    expect(applyCompletion(text, trigger, insert)).toEqual({
      text: "review this with /code-review and then /pr",
      caret: 30,
    });
  });

  it("replaces the whole token under the caret and keeps the rest", () => {
    const text = "see @pa and more";
    const trigger = activeTrigger(text, 6)!;
    const insert = completionText(trigger, { path: "src/parser.ts", kind: "file" });
    expect(applyCompletion(text, trigger, insert)).toEqual({
      text: "see @src/parser.ts and more",
      caret: 19,
    });
  });

  it("quotes a path with spaces and leaves a folder open", () => {
    const trigger = activeTrigger("@", 1)!;
    expect(completionText(trigger, { path: "My Docs/a.md", kind: "file" })).toBe(
      '@"My Docs/a.md" ',
    );
    expect(completionText(trigger, { path: "src/", kind: "dir" })).toBe("@src/");
  });
});

describe("checkImages", () => {
  const file = (name: string, type = "image/png", size = 1000) => ({ name, type, size });

  it("accepts images and says why the rest can't go", () => {
    const { accepted, problems } = checkImages(0, [
      file("a.png"),
      file("notes.txt", "text/plain"),
      file("huge.jpg", "image/jpeg", 6 * 1024 * 1024),
    ]);
    expect(accepted.map((f) => f.name)).toEqual(["a.png"]);
    expect(problems).toEqual([
      "notes.txt isn't a PNG, JPEG, GIF or WebP image.",
      "huge.jpg is larger than 5 MB.",
    ]);
  });

  it("stops at ten images per message", () => {
    const { accepted, problems } = checkImages(9, [file("a.png"), file("b.png"), file("c.png")]);
    expect(accepted).toHaveLength(1);
    expect(problems).toEqual(["At most 10 images go with one message."]);
  });
});

describe("queuedUserIds", () => {
  const at = "2026-01-01T00:00:00Z";
  const user = (id: string): ChatItem => ({ id, at, kind: "user", text: id, attachments: [] });
  const said = (id: string): ChatItem => ({
    id,
    at,
    kind: "assistant",
    text: "…",
    streaming: false,
  });
  const done = (id: string): ChatItem => ({
    id,
    at,
    kind: "result",
    isError: false,
    durationMs: 1,
    costUsd: null,
  });

  it("marks messages sent mid-turn until Claude answers after them", () => {
    const items = [user("u1"), said("a1"), user("u2"), user("u3")];
    expect([...queuedUserIds(items, true)]).toEqual(["u2", "u3"]);
    expect([...queuedUserIds([...items, said("a2")], true)]).toEqual([]);
  });

  it("never marks the message that starts a turn, or anything when Claude is idle", () => {
    expect([...queuedUserIds([user("u1"), said("a1"), done("r1"), user("u2")], true)]).toEqual([]);
    expect([...queuedUserIds([user("u1"), said("a1"), user("u2")], false)]).toEqual([]);
    const interrupted: ChatItem = {
      id: `${INTERRUPTED_PREFIX}1`,
      at,
      kind: "system",
      text: "Interrupted.",
    };
    expect([...queuedUserIds([user("u1"), said("a1"), interrupted, user("u2")], true)]).toEqual([]);
  });

  it("keeps the marks through a notice that comes mid-turn", () => {
    const notice: ChatItem = { id: "rate-limit:five_hour:1", at, kind: "system", text: "Limit" };
    const items = [user("u1"), said("a1"), user("u2"), notice];
    expect([...queuedUserIds(items, true)]).toEqual(["u2"]);
  });
});

describe("sortAttachments", () => {
  const file = (name: string, type: string, mb: number) => ({ name, type, size: mb * 1024 * 1024 });
  const none = { images: 0, files: 0, fileBytes: 0 };

  it("keeps images inline and the rest as files, within the message's limits", () => {
    const sorted = sortAttachments(
      none,
      [
        file("a.png", "image/png", 1),
        file("big.png", "image/png", 6),
        file("empty.txt", "", 0),
        file("huge.json", "application/json", 11),
        file("one.pdf", "application/pdf", 9),
        file("two.zip", "application/zip", 9),
        file("three.csv", "text/csv", 9),
      ],
      { images: true, files: true },
    );
    expect(sorted.images.map((f) => f.name)).toEqual(["a.png"]);
    // An image too large to go inline goes as a copy.
    expect(sorted.files.map((f) => f.name)).toEqual(["big.png", "one.pdf", "two.zip"]);
    expect(sorted.problems).toEqual([
      "empty.txt is empty or a folder.",
      "huge.json is larger than 10 MB: put it in the project and mention it with @.",
      "three.csv would take this message's files over 25 MB: send it with the next message.",
    ]);
  });

  it("names what is left out past the 10th file", () => {
    const sorted = sortAttachments(
      { images: 0, files: 9, fileBytes: 0 },
      [file("a.md", "", 1), file("b.md", "", 1), file("c.md", "", 1)],
      { images: true, files: true },
    );
    expect(sorted.files.map((f) => f.name)).toEqual(["a.md"]);
    expect(sorted.problems).toEqual([
      "b.md and 1 more weren't added: at most 10 files go with one message.",
    ]);
  });
});
