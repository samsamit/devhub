// @vitest-environment happy-dom
// Pick mode (docs/specs/context-picker.md 1): what an element stands for, and
// the page while a composer picks: the outline, the marks, clicks, keys, Esc.

import { TicketIcon } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  PICK_KEEP,
  pickable,
  pickHint,
  pickTarget,
  watchPicks,
  type ContextKind,
  type ContextOption,
  type PickSession,
} from "../../client/context.ts";
import { setContextKinds } from "../../client/context.ts";
import { Mention, MentionScopeProvider, setMentions } from "../../client/mentions.ts";
import { TREE_ITEM, TREE_NODE } from "../../client/tree.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { formatTokens } from "./ContextPicker.tsx";

const kinds: ContextKind[] = [
  {
    kind: "ticket",
    label: "Tickets",
    icon: TicketIcon,
    search: () => [],
    fromTree: (id) => ({ kind: "ticket", target: `T-${id}`, title: `Ticket ${id}` }),
  },
  {
    kind: "page",
    label: "Pages",
    icon: TicketIcon,
    search: () => [],
    treeKind: "pages.page",
    fromTree: (id) => (id === "gone" ? null : { kind: "page", target: id, title: `Page ${id}` }),
  },
];

const card = (option: ContextOption) =>
  Object.entries(pickable(option))
    .map(([k, v]) => `${k}='${v.replace(/'/g, "&#39;")}'`)
    .join(" ");

beforeEach(() => {
  document.body.innerHTML = `
    <ul>
      <li ${TREE_NODE}="project:a"><button ${TREE_ITEM} id="project">alpha</button>
        <ul><li ${TREE_NODE}="ticket:1"><button ${TREE_ITEM} id="row"><span id="row-label">Ticket 1</span></button></li>
        <li ${TREE_NODE}="pages.page:gone"><button ${TREE_ITEM} id="gone">gone</button></li></ul>
      </li>
    </ul>
    <div id="card" ${card({ kind: "ticket", target: "T-9", params: { project: "p" }, title: "Nine's" })}>
      <span id="inside">T-9</span>
      <span id="chip" ${card({ kind: "page", target: "pg", title: "A page" })}>page</span>
    </div>
    <button id="plain">Plain</button>
    <div ${PICK_KEEP}><button id="kept">Send</button></div>`;
});
afterEach(() => {
  document.body.innerHTML = "";
});

const $ = (id: string) => document.getElementById(id)!;

describe("pickTarget", () => {
  it("reads an item from the element or its nearest marked ancestor", () => {
    expect(pickTarget($("inside"), kinds)).toMatchObject({
      el: $("card"),
      option: { kind: "ticket", target: "T-9", params: { project: "p" }, title: "Nine's" },
    });
    // The innermost item wins: a chip inside a card is the chip.
    expect(pickTarget($("chip"), kinds)?.option.target).toBe("pg");
  });

  it("names a sidebar row through its node and its kind's fromTree", () => {
    expect(pickTarget($("row-label"), kinds)).toMatchObject({
      el: $("row"),
      option: { kind: "ticket", target: "T-1" },
    });
  });

  it("is none for a row that isn't an item, and for what isn't marked", () => {
    expect(pickTarget($("project"), kinds)).toBeNull();
    expect(pickTarget($("gone"), kinds)).toBeNull();
    expect(pickTarget($("plain"), kinds)).toBeNull();
  });
});

describe("watchPicks", () => {
  let picked: string[];
  let session: PickSession;
  let onStop: () => void;
  let watching: ReturnType<typeof watchPicks> | null = null;
  beforeEach(() => {
    picked = [];
    session = {
      accepts: (o) => o.kind !== "page",
      has: (o) => picked.includes(o.target),
      toggle: (o) => {
        if (picked.includes(o.target)) {
          picked = picked.filter((t) => t !== o.target);
          return "removed";
        }
        picked.push(o.target);
        return "added";
      },
    };
    onStop = vi.fn();
    watching = watchPicks(session, { kinds, onStop });
  });
  afterEach(() => {
    watching?.stop();
    watching = null;
  });

  it("turns a click on an item into a pick, and again into a removal, opening nothing", () => {
    const opened = vi.fn();
    $("row").addEventListener("click", opened);
    $("row-label").click();
    expect(picked).toEqual(["T-1"]);
    expect($("row").hasAttribute("data-context-picked")).toBe(true);
    $("row").click();
    expect(picked).toEqual([]);
    expect($("row").hasAttribute("data-context-picked")).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });

  it("ignores clicks on what can't go along, and leaves the composer's own alone", () => {
    const plain = vi.fn();
    const kept = vi.fn();
    $("plain").addEventListener("click", plain);
    $("kept").addEventListener("click", kept);
    $("plain").click();
    $("chip").click(); // a kind this composer doesn't take
    $("project").click();
    expect(plain).not.toHaveBeenCalled();
    expect(picked).toEqual([]);
    $("kept").click();
    expect(kept).toHaveBeenCalledOnce();
  });

  it("marks what can be picked, giving a tab stop where there is none", () => {
    expect($("card").hasAttribute("data-context-pickable")).toBe(true);
    expect($("card").getAttribute("tabindex")).toBe("0");
    expect($("row").hasAttribute("data-context-pickable")).toBe(true);
    expect($("row").hasAttribute("tabindex")).toBe(false);
    expect($("chip").hasAttribute("data-context-pickable")).toBe(false);
    expect($("project").hasAttribute("data-context-pickable")).toBe(false);
    expect(document.documentElement.hasAttribute("data-picking")).toBe(true);
  });

  it("outlines the item under the pointer or focus", () => {
    $("inside").dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect($("card").hasAttribute("data-context-hover")).toBe(true);
    $("row").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect($("card").hasAttribute("data-context-hover")).toBe(false);
    expect($("row").hasAttribute("data-context-hover")).toBe(true);
  });

  it("keeps hover cards shut: the pointer reaches nothing outside the composer", () => {
    const hovered = vi.fn();
    $("card").addEventListener("pointerover", hovered);
    $("kept").addEventListener("pointerover", hovered);
    $("inside").dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(hovered).not.toHaveBeenCalled();
    $("kept").dispatchEvent(new Event("pointerover", { bubbles: true }));
    expect(hovered).toHaveBeenCalledOnce();
  });

  it("picks the focused item with Enter or Space", () => {
    $("card").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(picked).toEqual(["T-9"]);
    $("row").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(picked).toEqual(["T-9", "T-1"]);
  });

  it("stops on Esc, after a menu or list open in the composer closes", () => {
    $("kept").setAttribute("aria-expanded", "true");
    $("kept").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onStop).not.toHaveBeenCalled();
    $("plain").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("lets no key work a control outside the composer, so no menu opens there", () => {
    const keys = vi.fn();
    $("plain").setAttribute("aria-haspopup", "menu");
    $("plain").addEventListener("keydown", keys);
    for (const key of ["Enter", " ", "ArrowDown"]) {
      $("plain").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }
    expect(keys).not.toHaveBeenCalled();
    // The composer's own keys still work.
    const kept = vi.fn();
    $("kept").addEventListener("keydown", kept);
    $("kept").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(kept).toHaveBeenCalledOnce();
  });

  it("marks an item drawn after picking began", async () => {
    const late = document.createElement("div");
    late.id = "late";
    for (const [k, v] of Object.entries(
      pickable({ kind: "ticket", target: "T-5", title: "Five" }),
    )) {
      late.setAttribute(k, v);
    }
    document.body.append(late);
    await vi.waitFor(() => expect(late.hasAttribute("data-context-pickable")).toBe(true));
    expect(late.getAttribute("tabindex")).toBe("0");
  });

  it("puts the page back when it stops", () => {
    $("card").dispatchEvent(new Event("pointerover", { bubbles: true }));
    watching!.stop();
    watching = null;
    for (const attr of ["data-context-pickable", "data-context-hover", "tabindex"]) {
      expect($("card").hasAttribute(attr)).toBe(false);
    }
    expect(document.documentElement.hasAttribute("data-picking")).toBe(false);
    const plain = vi.fn();
    $("plain").addEventListener("click", plain);
    $("plain").click();
    expect(plain).toHaveBeenCalledOnce();
  });
});

describe("a mention chip in pick mode", () => {
  afterEach(() => {
    cleanup();
    setMentions([]);
    setContextKinds([]);
  });
  const Chip = ({ target }: { target: string }) => <button>{target}</button>;

  it("is pickable as the item its kind names when picked, and plain where its kind isn't context", () => {
    let known = ["T-1"];
    const ticketKind: ContextKind = {
      ...kinds[0]!,
      fromMention: (target, params, scope) =>
        known.includes(target)
          ? {
              kind: "ticket",
              target,
              params: { project: params.project ?? scope.project! },
              title: `Named ${target}`,
            }
          : null,
    };
    setMentions([
      { kind: "ticket", Chip },
      { kind: "path", Chip },
    ]);
    setContextKinds([ticketKind]);
    render(
      <MentionScopeProvider project="here">
        <Mention kind="ticket" target="T-1" params={{ project: "p" }} />
        <Mention kind="ticket" target="T-2" />
        <Mention kind="path" target="/tmp" />
      </MentionScopeProvider>,
    );
    const at = (text: string) => pickTarget(screen.getByText(text), [ticketKind])?.option ?? null;
    expect(at("T-1")).toEqual({
      kind: "ticket",
      target: "T-1",
      params: { project: "p" },
      title: "Named T-1",
    });
    expect(at("T-2")).toBeNull();
    expect(at("/tmp")).toBeNull();
    // Looked up when picked: an item that arrives after the chip drew is found, in the chat's project.
    known = ["T-1", "T-2"];
    expect(at("T-2")).toMatchObject({ target: "T-2", params: { project: "here" } });
  });
});

it("formats tokens as people read them", () => {
  expect([840, 1200, 1000, 18_400].map(formatTokens)).toEqual(["840", "1.2k", "1k", "18k"]);
});

describe("pick mode where nothing can be picked, and roles", () => {
  const withWhy: ContextKind[] = [
    {
      kind: "pr",
      label: "PR lines",
      icon: TicketIcon,
      search: () => [],
      fromMention: (_t, params) =>
        params.commit ? { kind: "pr", target: "1/a.ts:L1", title: "t" } : null,
      whyNot: (_t, params) => (params.commit ? null : "Open it to choose lines"),
    },
  ];
  const session: PickSession = {
    accepts: () => true,
    has: () => false,
    toggle: () => "added",
  };
  let hints: (string | null)[];
  let watching: ReturnType<typeof watchPicks>;
  const mention = (params: object) =>
    `data-context-mention='${JSON.stringify({ kind: "pr", target: "1/a.ts:L1", params })}'`;

  beforeEach(() => {
    hints = [];
    document.body.innerHTML = `
      <div id="lines" ${Object.entries(pickHint("Choose lines first"))
        .map(([k, v]) => `${k}="${v}"`)
        .join(" ")}><span id="lines-in">heading</span></div>
      <span id="unpinned" ${mention({})}>chip</span>
      <span id="pinned" ${mention({ commit: "abc1234" })}>chip</span>
      <div id="card" ${card({ kind: "ticket", target: "T-9", title: "Nine" })}>T-9</div>
      <button id="btn" ${card({ kind: "ticket", target: "T-8", title: "Eight" })}>x</button>`;
    watching = watchPicks(session, {
      kinds: [...kinds, ...withWhy],
      onHint: (h) => hints.push(h),
      onStop: () => {},
    });
  });
  afterEach(() => watching.stop());

  const over = (id: string) =>
    document
      .getElementById(id)!
      .dispatchEvent(new PointerEvent("pointerover", { bubbles: true, cancelable: true }));

  it("tells why a hinted element can't be picked, and nothing once the pointer is on an item", () => {
    over("lines-in");
    expect(hints.at(-1)).toBe("Choose lines first");
    over("card");
    expect(hints.at(-1)).toBeNull();
    expect(document.getElementById("lines")!.hasAttribute("data-context-pickable")).toBe(false);
  });

  it("asks the kind why a chip isn't an item", () => {
    over("unpinned");
    expect(hints.at(-1)).toBe("Open it to choose lines");
    over("pinned");
    expect(hints.at(-1)).toBeNull();
  });

  it("gives an item with no role of its own role button and its title as a name, and takes them back", () => {
    const card = document.getElementById("card")!;
    expect(card.getAttribute("role")).toBe("button");
    expect(card.getAttribute("aria-label")).toBe("Nine");
    expect(document.getElementById("btn")!.hasAttribute("role")).toBe(false);
    watching.stop();
    expect(card.hasAttribute("role")).toBe(false);
    expect(card.hasAttribute("aria-label")).toBe(false);
  });
});
