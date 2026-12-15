// How a paired browser shows it is the person's (ADR 0006). Pure, so the
// browser (core/client/person.ts) and the server (core/pairing.ts) share it.

/** The header a paired browser sends its token in. */
export const PERSON_HEADER = "x-devhub-person";
/** The WebSocket subprotocol offered first; the token is offered next to it (a socket takes no header). */
export const PERSON_PROTOCOL = "devhub";
/** What a browser signs to open a session: this, then the server's one-time challenge. */
export const SESSION_MESSAGE = "dev-hub session ";
