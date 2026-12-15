import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { connectEvents } from "./events.ts";

class FakeSocket {
  static all: FakeSocket[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it("passes parsed events on and reconnects after a drop", () => {
  const onEvent = vi.fn();
  const onOpen = vi.fn();
  const stop = connectEvents({
    onEvent,
    onOpen,
    url: "ws://hub/api/events",
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  const first = FakeSocket.all[0]!;
  first.onopen?.();
  first.onmessage?.({ data: '{"type":"demo.added","item":{"id":"1"}}' });
  expect(onEvent).toHaveBeenCalledWith({ type: "demo.added", item: { id: "1" } });

  first.onclose?.();
  vi.advanceTimersByTime(500);
  expect(FakeSocket.all).toHaveLength(2);
  FakeSocket.all[1]!.onopen?.();
  expect(onOpen).toHaveBeenCalledTimes(2);

  stop();
  FakeSocket.all[1]!.onclose?.();
  vi.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(2);
  expect(FakeSocket.all[1]!.closed).toBe(true);
});
