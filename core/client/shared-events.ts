// One event socket for the whole page (D13): every panel listens through it,
// so adding panels adds listeners, not sockets. It opens with the first
// listener and closes with the last.

import type { HubEvent } from "../events.ts";
import { connectEvents, type EventsOptions } from "./events.ts";

export type HubListener = {
  onEvent: (event: HubEvent) => void;
  /**
   * Called when the socket connects again after a drop: events sent while it
   * was down are lost, so reload the items on screen through verbs. Load them
   * once yourself when you start listening; the first connect doesn't call it.
   */
  onReconnect?: () => void;
};

export function createSharedEvents(connect: typeof connectEvents = connectEvents) {
  const listeners = new Set<HubListener>();
  let stop: (() => void) | undefined;
  let connectedBefore = false;
  const options: EventsOptions = {
    onEvent: (event) => {
      for (const l of listeners) l.onEvent(event);
    },
    onOpen: () => {
      if (connectedBefore) for (const l of listeners) l.onReconnect?.();
      connectedBefore = true;
    },
  };
  /** Starts listening; returns the function that stops. */
  return function listen(listener: HubListener): () => void {
    // Wrap so one listener object added twice gets two independent slots.
    const slot: HubListener = {
      onEvent: (e) => listener.onEvent(e),
      onReconnect: () => listener.onReconnect?.(),
    };
    listeners.add(slot);
    if (!stop) {
      connectedBefore = false;
      stop = connect(options);
    }
    return () => {
      if (!listeners.delete(slot)) return;
      if (listeners.size === 0) {
        stop?.();
        stop = undefined;
      }
    };
  };
}

/** The page's shared event stream. */
export const listenToHub = createSharedEvents();
