// The in-process event bus (D12, D13). An event says what changed and carries
// the changed item, so subscribers apply it without refetching:
// `{ type: "projects.added", project }`. Never a bare "something changed".
// The HTTP server forwards every event to the browser over one WebSocket.

/** `type` is `<feature>.<what happened>`; the rest is the changed item(s). */
export type HubEvent = { type: string; [key: string]: unknown };

export type EventListener = (event: HubEvent) => void;

export type EventBus = {
  emit: (event: HubEvent) => void;
  /** Returns the unsubscribe function. */
  subscribe: (listener: EventListener) => () => void;
};

const EVENT_TYPE = /^[a-z][a-z0-9-]*\.[A-Za-z0-9.-]+$/;

export function createEventBus(): EventBus {
  const listeners = new Set<EventListener>();
  return {
    emit(event) {
      if (!EVENT_TYPE.test(event.type)) {
        throw new Error(`event type "${event.type}" must be "<feature>.<what>"`);
      }
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          // One broken subscriber must not stop the others from hearing it.
          console.error(`event listener failed on "${event.type}"`, error);
        }
      }
    },
    subscribe(listener) {
      // Wrap so the same function subscribed twice gets two independent slots.
      const slot: EventListener = (event) => listener(event);
      listeners.add(slot);
      return () => listeners.delete(slot);
    },
  };
}
