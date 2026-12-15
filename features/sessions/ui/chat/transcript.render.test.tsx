// @vitest-environment happy-dom
// D13 render tests: a streaming item re-renders only itself, and 50 sessions
// streaming at once stay within a render budget.
//
// Each item renderer is wrapped to count its renders by item id; the
// renderers sit below ChatItemView's memo, so a count that moves means the
// memo let that item through.

import {
  createItemStore,
  fromItems,
  upsert,
  useIds,
  type HubEvent,
  type ItemStore,
} from "@dev-hub/core/client";
import { act, cleanup, render } from "@testing-library/react";
import {
  Profiler,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ProfilerOnRenderCallback,
} from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionsEvent } from "../../chat.ts";
import { ChatTranscript } from "./ChatTranscript.tsx";
import { fixtureTranscript, longTranscript } from "./fixtures.ts";
import { stubLayout } from "./test-dom.ts";

const renders = vi.hoisted(() => new Map<string, number>());

vi.mock(import("./messages.tsx"), async (load) => count(await load()));
vi.mock(import("./ToolCall.tsx"), async (load) => count(await load()));
vi.mock(import("./PermissionCard.tsx"), async (load) => count(await load()));
vi.mock(import("./QuestionCard.tsx"), async (load) => count(await load()));

/** Wraps every component export so a render with an `item` prop is counted. */
function count<M extends object>(mod: M): M {
  const out = { ...mod } as Record<string, unknown>;
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== "function" || !/^[A-Z]/.test(name)) continue;
    const Component = value as (props: { item?: { id: string } }) => unknown;
    out[name] = (props: { item?: { id: string } }) => {
      if (props.item) renders.set(props.item.id, (renders.get(props.item.id) ?? 0) + 1);
      return Component(props);
    };
  }
  return out as M;
}

let restoreLayout: () => void;
beforeAll(() => {
  restoreLayout = stubLayout();
});
afterAll(() => restoreLayout());
afterEach(() => {
  cleanup();
  renders.clear();
});

const others = (except: Set<string>) =>
  [...renders.entries()].filter(([id]) => !except.has(id)).map(([, n]) => n);

describe("ChatTranscript (D13)", () => {
  it("re-renders only the item that changed, across 200 streaming updates", () => {
    let items: ChatItem[] = fixtureTranscript;
    let commits = 0;
    let duration = 0;
    const onRender: ProfilerOnRenderCallback = (_id, _phase, actual) => {
      commits++;
      duration += actual;
    };
    const view = () => (
      <Profiler id="transcript" onRender={onRender}>
        <ChatTranscript items={items} />
      </Profiler>
    );
    const { rerender } = render(view());

    // Every fixture item mounted once.
    expect(renders.size).toBe(fixtureTranscript.length);
    expect(Math.max(...renders.values())).toBe(1);

    for (let i = 0; i < 200; i++) {
      items = items.map((item) =>
        item.id === "a2" && item.kind === "assistant"
          ? { ...item, text: `${item.text} tok${i}` }
          : item,
      );
      act(() => rerender(view()));
    }

    expect(renders.get("a2")).toBe(201);
    expect(others(new Set(["a2"])).every((n) => n === 1)).toBe(true);
    // One commit per update, plus the mount and its measuring passes.
    expect(commits).toBeGreaterThanOrEqual(201);
    expect(commits).toBeLessThan(220);
    console.info(`single transcript: ${commits} commits, ${duration.toFixed(1)} ms rendering`);
  });

  it("50 sessions streaming at once: each frame renders one item per session (time budget in CI)", () => {
    const SESSIONS = 50;
    const ITEMS = 30;
    const FRAMES = 60;

    // The sessions apply, minimal: an item replaces by id, a delta appends.
    const apply = (state: ReturnType<ItemStore<ChatItem>["getState"]>, event: HubEvent) => {
      const e = event as SessionsEvent;
      if (e.type === "sessions.item") return upsert(state, e.item.id, e.item);
      if (e.type === "sessions.delta") {
        const item = state.items.get(e.itemId);
        if (item?.kind !== "assistant") return state;
        return upsert(state, item.id, { ...item, text: item.text + e.text });
      }
      return state;
    };

    const sessions = Array.from({ length: SESSIONS }, (_, s) => {
      const items = longTranscript(ITEMS, `s${s}`);
      const streamingId = items.findLast((i) => i.kind === "assistant")!.id;
      const store = createItemStore<ChatItem>({
        apply,
        initial: fromItems(items, (i) => i.id),
        schedule: () => {}, // flushed by hand, once per simulated frame
      });
      return { id: `s${s}`, store, streamingId };
    });

    // How a wired transcript reads its store: the id list plus each item.
    function useTranscript(store: ItemStore<ChatItem>) {
      const ids = useIds(store);
      const subscribe = useCallback(
        (listener: () => void) => {
          const offs = ids.map((id) => store.subscribeItem(id, listener));
          return () => offs.forEach((off) => off());
        },
        [store, ids],
      );
      const state = useSyncExternalStore(subscribe, store.getState);
      return useMemo(() => state.ids.map((id) => state.items.get(id)!), [state]);
    }
    function Session({ store }: { store: ItemStore<ChatItem> }) {
      return <ChatTranscript items={useTranscript(store)} />;
    }

    const commits = new Map<string, number>();
    let duration = 0;
    const onRender: ProfilerOnRenderCallback = (id, _phase, actual) => {
      commits.set(id, (commits.get(id) ?? 0) + 1);
      duration += actual;
    };

    render(
      <>
        {sessions.map((s) => (
          <Profiler key={s.id} id={s.id} onRender={onRender}>
            <Session store={s.store} />
          </Profiler>
        ))}
      </>,
    );
    const mounted = new Map(commits);
    const mountDuration = duration;
    duration = 0;
    expect(renders.size).toBe(SESSIONS * ITEMS);

    const start = performance.now();
    for (let f = 0; f < FRAMES; f++) {
      act(() => {
        for (const s of sessions) {
          s.store.dispatch({
            type: "sessions.delta",
            sessionId: s.id,
            itemId: s.streamingId,
            text: " tok",
          });
          s.store.dispatch({
            type: "sessions.delta",
            sessionId: s.id,
            itemId: s.streamingId,
            text: "en",
          });
        }
        for (const s of sessions) s.store.flush();
      });
    }
    const wall = performance.now() - start;

    const streaming = new Set(sessions.map((s) => s.streamingId));
    // Two deltas per frame apply in one flush: one render per frame.
    for (const id of streaming) expect(renders.get(id)).toBe(1 + FRAMES);
    expect(others(streaming).every((n) => n === 1)).toBe(true);
    // Each session commits once per frame (plus at most a measuring pass).
    for (const s of sessions) {
      const updates = commits.get(s.id)! - mounted.get(s.id)!;
      expect(updates).toBeGreaterThanOrEqual(FRAMES);
      expect(updates).toBeLessThanOrEqual(FRAMES + 2);
    }
    // Budget: React's rendering work for one frame of all 50 sessions, on
    // average. Measured ~14 ms in happy-dom (most of it re-parsing each
    // streaming message's last Markdown block); the budget leaves headroom
    // for slow CI machines. The render counts above are the strict check.
    // In the app only the visible sessions mount a transcript.
    const perFrame = duration / FRAMES;
    console.info(
      `50 sessions × ${ITEMS} items: mount ${mountDuration.toFixed(0)} ms, ${perFrame.toFixed(2)} ms rendering per frame, ${(wall / FRAMES).toFixed(1)} ms wall per frame`,
    );
    // Wall-clock time depends on how busy the machine is (parallel test runs,
    // agents working), so the budget fails only in CI; locally it's reported.
    // GitHub's 2-core runners measured ~55 ms; the budget catches a several-fold
    // slowdown, not noise.
    if (process.env.CI) expect(perFrame).toBeLessThan(100);
  }, 30_000);
});
