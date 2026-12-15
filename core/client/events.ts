// One WebSocket to the host's event stream, reconnecting with backoff. Each
// message is a `HubEvent` carrying the changed item (D13).

import type { HubEvent } from "../events.ts";
import { currentSession, personProtocols, personSession } from "./person.ts";

export type EventsOptions = {
  /** Called with each event. Feed it to your stores' `dispatch`. */
  onEvent: (event: HubEvent) => void;
  /**
   * Called on every (re)connect. Events sent while disconnected are lost, so
   * reload the items on screen through verbs here.
   */
  onOpen?: () => void;
  /** Defaults to `/api/events` on the page's host. */
  url?: string;
  /** For tests. */
  WebSocket?: typeof WebSocket;
};

const MIN_DELAY = 500;
const MAX_DELAY = 10_000;

/** Connects and keeps reconnecting until the returned function is called. */
export function connectEvents(options: EventsOptions): () => void {
  const Socket = options.WebSocket ?? WebSocket;
  const url =
    options.url ??
    `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/events`;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = MIN_DELAY;
  let stopped = false;

  const open = () => {
    // A paired browser offers its session's token (ADR 0006); the server refuses the socket without one.
    const protocols = personProtocols(currentSession());
    let opened = false;
    socket = protocols ? new Socket(url, protocols) : new Socket(url);
    socket.onopen = () => {
      opened = true;
      delay = MIN_DELAY;
      options.onOpen?.();
    };
    socket.onmessage = (message) => {
      try {
        options.onEvent(JSON.parse(String(message.data)) as HubEvent);
      } catch (error) {
        console.error("dev-hub event failed", error);
      }
    };
    socket.onclose = () => {
      if (stopped) return;
      // Refused, or the server is down: its session may be gone (a restart), so open a new one first.
      const next = opened
        ? open
        : () =>
            void personSession({ fresh: true })
              .catch(() => null)
              .then(() => !stopped && open());
      timer = setTimeout(next, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    };
  };
  open();

  return () => {
    stopped = true;
    clearTimeout(timer);
    socket?.close();
  };
}
