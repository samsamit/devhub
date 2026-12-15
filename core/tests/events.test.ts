import { describe, expect, it, vi } from "vite-plus/test";
import { createEventBus } from "../index.ts";

describe("createEventBus", () => {
  it("delivers each event, with its item, to every subscriber", () => {
    const bus = createEventBus();
    const a = vi.fn();
    const b = vi.fn();
    bus.subscribe(a);
    bus.subscribe(b);
    const event = { type: "demo.added", item: { id: "1" } };
    bus.emit(event);
    expect(a).toHaveBeenCalledWith(event);
    expect(b).toHaveBeenCalledWith(event);
  });

  it("stops delivering after unsubscribe", () => {
    const bus = createEventBus();
    const listener = vi.fn();
    const off = bus.subscribe(listener);
    off();
    bus.emit({ type: "demo.added" });
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps delivering when one subscriber throws", () => {
    const bus = createEventBus();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = vi.fn();
    bus.subscribe(() => {
      throw new Error("boom");
    });
    bus.subscribe(after);
    bus.emit({ type: "demo.added" });
    expect(after).toHaveBeenCalled();
    error.mockRestore();
  });

  it("rejects a type not named <feature>.<what>", () => {
    expect(() => createEventBus().emit({ type: "changed" })).toThrow(/<feature>.<what>/);
  });
});
