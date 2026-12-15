import { expect, it, vi } from "vite-plus/test";
import type { EventsOptions } from "./events.ts";
import { createSharedEvents } from "./shared-events.ts";

function fakeConnect() {
  const opened: EventsOptions[] = [];
  const stop = vi.fn();
  const connect = (options: EventsOptions) => {
    opened.push(options);
    return stop;
  };
  return { connect, opened, stop };
}

it("shares one socket, reports only reconnects, and closes after the last listener leaves", () => {
  const { connect, opened, stop } = fakeConnect();
  const listen = createSharedEvents(connect);
  const a = { onEvent: vi.fn(), onReconnect: vi.fn() };
  const b = { onEvent: vi.fn() };
  const offA = listen(a);
  const offB = listen(b);
  expect(opened).toHaveLength(1);

  opened[0]!.onOpen?.();
  expect(a.onReconnect).not.toHaveBeenCalled();
  opened[0]!.onOpen?.();
  expect(a.onReconnect).toHaveBeenCalledTimes(1);
  opened[0]!.onEvent({ type: "demo.added" });
  expect(a.onEvent).toHaveBeenCalledWith({ type: "demo.added" });
  expect(b.onEvent).toHaveBeenCalledWith({ type: "demo.added" });

  offA();
  offA();
  expect(stop).not.toHaveBeenCalled();
  offB();
  expect(stop).toHaveBeenCalledTimes(1);

  listen(a);
  expect(opened).toHaveLength(2);
  opened[1]!.onOpen?.();
  expect(a.onReconnect).toHaveBeenCalledTimes(1);
});
