// @vitest-environment happy-dom
// Markdown rendered safely, and the Markdown file viewer's Preview / Code toggle.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { closeView, layoutStore } from "../../client/layout.ts";
import { installShell } from "../../client/shell.ts";
import {
  MentionScopeProvider,
  setMentions,
  type MentionProps,
  type MentionKind,
} from "../../client/mentions.ts";
import { matchAll } from "../../mentions.ts";
import { Markdown, MarkdownViewer, splitBlocks } from "./Markdown.tsx";

afterEach(cleanup);

describe("Markdown", () => {
  it("splits blocks at blank lines but not inside code fences", () => {
    const fence = "~~~";
    expect(splitBlocks(`a\n\nb\n${fence}\nx\n\ny\n${fence}\n\nc`)).toEqual([
      "a",
      `b\n${fence}\nx\n\ny\n${fence}`,
      "c",
    ]);
  });

  it("drops raw HTML and unsafe links", () => {
    const { container } = render(
      <Markdown text={'Hi <img src=x onerror="alert(1)"> [link](javascript:alert(1)) **bold**'} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href") ?? "").not.toContain("javascript");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
  });

  it("links only to web and mail addresses; a relative link shows as text", () => {
    const { container } = render(
      <Markdown text="[docs](https://example.com) [ref](reference.md) [mail](mailto:a@b.c)" />,
    );
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.com", "mailto:a@b.c"]);
    expect(container.textContent).toContain("ref");
  });

  it("shows an image as its alt text and a link, never loading it", () => {
    const { container } = render(<Markdown text="![secret](https://evil.example/?d=abc)" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Image: secret");
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://evil.example/?d=abc");
    expect(link?.textContent).toBe("https://evil.example/?d=abc");
  });

  it("lets a media slot draw an https image of external text only; null keeps the link", () => {
    const media = (src: string, alt: string) =>
      src.includes("shown") ? <mark>{`${alt}@${src}`}</mark> : null;
    const text =
      "![a](https://x.test/shown.png) ![b](https://x.test/kept.png) ![c](http://x.test/shown.png)";
    const { container, rerender } = render(<Markdown text={text} external media={media} />);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual([
      "a@https://x.test/shown.png",
    ]);
    expect(container.textContent).toContain("Image: b");
    expect(container.textContent).toContain("Image: c");
    rerender(<Markdown text={text} media={media} />);
    expect(container.querySelector("mark")).toBeNull();
  });
});

describe("MarkdownViewer", () => {
  const source = "---\nname: deploy\n---\n\n# Deploy\n\nShip **it**.\n";
  const frontmatter = {
    name: "deploy",
    "allowed-tools": ["Read", "Bash(pnpm test *)"],
    "user-invocable": false,
    hooks: { Stop: "check" },
  };
  const body = "# Deploy\n\nShip **it**.\n";

  const preview = () => screen.getByRole("article", { name: "SKILL.md, preview" });
  const toggle = (name: string) => screen.getByRole("radio", { name });

  it("opens on the preview: frontmatter as fields, the body rendered", () => {
    render(
      <MarkdownViewer source={source} frontmatter={frontmatter} body={body} label="SKILL.md" />,
    );
    expect(toggle("Preview").getAttribute("aria-checked")).toBe("true");
    const article = preview();
    expect(article.querySelector("h1")?.textContent).toBe("Deploy");
    expect(article.querySelector("strong")?.textContent).toBe("it");
    // Fields read as people read them: a list as its items, a boolean as Off, an object as fields.
    const terms = [...article.querySelectorAll("header dt")].map((dt) => dt.textContent);
    expect(terms).toEqual(["name", "allowed-tools", "user-invocable", "hooks", "Stop"]);
    const items = [...article.querySelectorAll("header li")].map((li) => li.textContent);
    expect(items).toEqual(["Read", "Bash(pnpm test *)"]);
    expect(article.textContent).toContain("Off");
    // No raw frontmatter in the preview.
    expect(article.textContent).not.toContain("---");
  });

  it("shows the whole source, wrapped, on Code, and goes back to the preview", () => {
    const { container } = render(
      <MarkdownViewer source={source} frontmatter={frontmatter} body={body} label="SKILL.md" />,
    );
    fireEvent.click(toggle("Code"));
    expect(screen.queryByRole("article")).toBeNull();
    const pre = container.querySelector("pre");
    expect(pre?.hasAttribute("data-wrap")).toBe(true);
    expect(pre?.textContent).toContain("name: deploy");
    expect(pre?.textContent).toContain("Ship **it**.");
    fireEvent.click(toggle("Preview"));
    expect(preview()).toBeTruthy();
  });

  it("opens on the side asked for, and names the file on Copy", () => {
    render(<MarkdownViewer source={"---\nbad: [\n---\n"} label="SKILL.md" defaultMode="code" />);
    expect(toggle("Code").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Copy SKILL.md" })).toBeTruthy();
  });

  it("shows no header for a file without frontmatter", () => {
    render(<MarkdownViewer source={"# Notes\n"} label="SKILL.md" />);
    expect(preview().querySelector("header")).toBeNull();
    expect(preview().querySelector("h1")?.textContent).toBe("Notes");
  });

  it("edits the source on Code when given onSourceChange, and previews it", () => {
    const onSourceChange = vi.fn();
    render(
      <MarkdownViewer
        source={"Draft"}
        label="CLAUDE.md"
        onSourceChange={onSourceChange}
        body={"Draft"}
      />,
    );
    const box = screen.getByRole("textbox", { name: "Text of CLAUDE.md" });
    fireEvent.change(box, { target: { value: "Draft 2" } });
    expect(onSourceChange).toHaveBeenCalledWith("Draft 2");
    fireEvent.click(toggle("Preview"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("article").textContent).toContain("Draft");
  });
});

describe("Markdown's live mentions", () => {
  const Chip = ({ target, params, label, exact, scope }: MentionProps) => (
    <span
      data-chip={target}
      data-exact={String(exact)}
      data-project={scope.project ?? params.project ?? ""}
    >
      {label ?? target}
    </span>
  );
  const ticket: MentionKind = {
    kind: "ticket",
    find: (text) => matchAll(text, /\bT-\d+\b/, (m) => ({ target: m[0] })),
    Chip,
  };
  const page: MentionKind = { kind: "page", Chip };
  afterEach(() => setMentions([]));

  const chips = (container: HTMLElement) =>
    [...container.querySelectorAll("[data-chip]")].map((el) => ({
      target: el.getAttribute("data-chip"),
      exact: el.getAttribute("data-exact"),
      text: el.textContent,
    }));

  it("renders a devhub: link as its kind's chip, never as an href", () => {
    setMentions([ticket, page]);
    const { container } = render(<Markdown text="See [the plan](devhub:page/p1)." />);
    expect(chips(container)).toEqual([{ target: "p1", exact: "true", text: "the plan" }]);
    expect(container.querySelector("a")).toBeNull();
  });

  it("recognises plain text, and inline code only when it is the whole span", () => {
    setMentions([ticket]);
    const { container } = render(
      <Markdown text={"T-1 waits; `T-2` too; `run T-3` not.\n\n```\nT-4 stays\n```"} />,
    );
    expect(chips(container).map((c) => [c.target, c.exact])).toEqual([
      ["T-1", "false"],
      ["T-2", "false"],
    ]);
    expect(container.querySelector("[data-chip=T-2] code")?.textContent).toBe("T-2");
    expect(container.textContent).toContain("run T-3");
    expect(container.textContent).toContain("T-4 stays");
  });

  it("leaves link text alone and shows a kind no feature runs as its text", () => {
    setMentions([ticket]);
    const { container } = render(
      <Markdown text="[about T-1](https://example.com) and [gone](devhub:room/r1)" />,
    );
    expect(chips(container)).toEqual([]);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(container.textContent).toContain("gone");
  });

  it("never makes a devhub: image an href", () => {
    setMentions([ticket]);
    const { container } = render(<Markdown text="![x](devhub:path//etc/passwd)" />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.innerHTML).not.toContain("devhub:");
  });

  it("gives the chips the chat's project", () => {
    setMentions([ticket]);
    const { container } = render(
      <MentionScopeProvider project="billing">
        <Markdown text="T-9" />
      </MentionScopeProvider>,
    );
    expect(container.querySelector("[data-chip]")?.getAttribute("data-project")).toBe("billing");
  });

  it("drops a feature's chips when it stops", () => {
    setMentions([ticket]);
    const { container } = render(<Markdown text="T-1" />);
    expect(chips(container)).toHaveLength(1);
    act(() => setMentions([]));
    expect(chips(container)).toHaveLength(0);
    expect(container.textContent).toBe("T-1");
  });
});

describe("MentionChip", () => {
  it("closes its card on a click and keeps it closed while focus stays", async () => {
    const { MentionChip } = await import("./MentionChip.tsx");
    const onOpen = vi.fn();
    render(
      <MentionChip label="T-1" title="Idempotent invoices" onOpen={onOpen} openLabel="Open T-1" />,
    );
    const chip = screen.getByRole("button", { name: "Open T-1" });
    fireEvent.focus(chip);
    expect(await screen.findByText("Idempotent invoices")).toBeTruthy();
    fireEvent.click(chip);
    fireEvent.focus(chip);
    expect(onOpen).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(screen.queryByText("Idempotent invoices")).toBeNull());
  });
});

describe("MentionChip menu (T-64)", () => {
  const clipboard = vi.fn<(text: string) => Promise<void>>();
  beforeEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboard },
      configurable: true,
    });
    clipboard.mockReset();
    clipboard.mockResolvedValue(undefined);
    closeView("center");
    closeView("right");
  });
  afterEach(() => installShell(null as never)());
  const LINK = "devhub:ticket/T-1?project=p1";
  const chip = async (props: Record<string, unknown>) => {
    const { MentionChip } = await import("./MentionChip.tsx");
    const { MentionLinkContext } = await import("../../client/mention-link.ts");
    render(
      <MentionLinkContext.Provider value={LINK}>
        <MentionChip label="T-1" title="Idempotent" openLabel="Open T-1" {...props} />
      </MentionLinkContext.Provider>,
    );
  };
  const view = { kind: "ticket", params: { id: "T-1" } };
  const opened = () => layoutStore.getState().views;

  it("left click opens the view in the right pane, Alt-click in the center", async () => {
    await chip({ view });
    const el = screen.getByRole("button", { name: "Open T-1" });
    fireEvent.click(el);
    expect(opened().right?.kind).toBe("ticket");
    expect(opened().center).toBeNull();
    fireEvent.click(el, { altKey: true });
    expect(opened().center?.kind).toBe("ticket");
  });

  it("right-click shows the open items in the row menus' words and Copy link, and runs them", async () => {
    const focus = vi.fn();
    installShell({ focus, revealSidebar: vi.fn(), toggleSidebar: vi.fn() });
    await chip({ view });
    const el = screen.getByRole("button", { name: "Open T-1" });
    fireEvent.contextMenu(el);
    expect(await screen.findByRole("menuitem", { name: "Open on the right" })).toBeTruthy();
    const center = screen.getByRole("menuitem", { name: /Open in the center/ });
    expect(center.textContent).toMatch(/(⌥Click|Alt\+Click)/);
    fireEvent.click(center);
    // After the menu closed, the view opens and focus goes into its pane.
    await vi.waitFor(() => expect(opened().center?.kind).toBe("ticket"));
    await vi.waitFor(() => expect(focus).toHaveBeenCalledWith("center", undefined));
    fireEvent.contextMenu(el);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith(LINK));
    expect(await screen.findByRole("status")).toBeTruthy();
    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe("Copied"));
  });

  it("says when the link couldn't be copied", async () => {
    clipboard.mockRejectedValue(new Error("denied"));
    await chip({});
    fireEvent.contextMenu(screen.getByText("T-1"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Couldn't copy the link"),
    );
  });

  it("the ContextMenu key and Shift+F10 open the menu, once", async () => {
    await chip({ view });
    const el = screen.getByRole("button", { name: "Open T-1" });
    expect(el.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
    el.focus();
    fireEvent.keyDown(el, { key: "ContextMenu" });
    expect(await screen.findByRole("menuitem", { name: "Copy link" })).toBeTruthy();
    // The native event of the same press, a moment later, doesn't reopen or move it.
    const native = fireEvent.contextMenu(el);
    expect(native).toBe(false);
    fireEvent.keyDown(document.activeElement ?? el, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    fireEvent.keyDown(el, { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menuitem", { name: "Copy link" })).toBeTruthy();
  });

  it("keeps the hover card shut over a quick right-click's menu", async () => {
    await chip({ view, title: "Card title" });
    const el = screen.getByRole("button", { name: "Open T-1" });
    fireEvent.pointerEnter(el);
    fireEvent.pointerMove(el);
    fireEvent.contextMenu(el);
    await screen.findByRole("menuitem", { name: "Copy link" });
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByText("Card title")).toBeNull();
  });

  it("stays selectable text, and a chip with no open action shows only Copy link", async () => {
    await chip({});
    const el = screen.getByText("T-1").closest("[data-slot], span")!;
    fireEvent.contextMenu(screen.getByText("T-1"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Copy link"]);
    expect(el).toBeTruthy();
  });

  it("the trigger carries select-text", async () => {
    await chip({ view });
    expect(screen.getByRole("button", { name: "Open T-1" }).className).toContain("select-text");
  });

  it("a chip with its own click offers that action by its menu label", async () => {
    const onOpen = vi.fn();
    await chip({ onOpen, openMenuLabel: "Answer" });
    fireEvent.contextMenu(screen.getByRole("button", { name: "Open T-1" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Answer" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("names its status for screen readers and hides Open in the center on a narrow screen", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: true,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as never;
    try {
      await chip({ view, status: { label: "Needs you" } });
      const el = screen.getByRole("button", { name: "Open T-1, Needs you" });
      fireEvent.contextMenu(el);
      await screen.findByRole("menuitem", { name: "Open on the right" });
      expect(screen.queryByRole("menuitem", { name: /center/ })).toBeNull();
    } finally {
      window.matchMedia = real;
    }
  });
});
