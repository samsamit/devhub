// The room as one chat (docs/specs/room-one-chat.md 5.2), the pure part: what
// shows in full (the person's messages, the lead's and the main lead's to
// them, a member's answer to them, a message to the lead that wasn't
// delivered) and the runs of crew traffic between them, each one line with who
// took part, how many messages, the last verdict and any failed delivery.
// Crew changes and dev-hub's messages to the lead belong to the run.

import { LEAD, MAIN_LEAD, USER, type Message } from "../contract.ts";
import { marksOf } from "./thread.ts";

export type ChatRow =
  | {
      kind: "message";
      message: Message;
      /** A member's message to the person that answers theirs (its replyTo is the person's). */
      answersYou: boolean;
    }
  | {
      kind: "crew";
      /** Its first seq: the row's key. */
      key: number;
      messages: Message[];
      /** The last verdict in it, if any. */
      verdict: "ready" | "not ready" | null;
      /** A delivery in it failed. */
      failed: boolean;
    };

/** A row as the chat draws it: an opened crew line is followed by its messages. */
export type ShownRow =
  | Extract<ChatRow, { kind: "message" }>
  | (Extract<ChatRow, { kind: "crew" }> & { open: boolean })
  | { kind: "crewMessage"; message: Message };

/** Whether a message shows in full in the chat; the rest folds into crew lines. */
function inFull(message: Message): boolean {
  if (message.change) return false;
  if (message.from === USER || message.from === MAIN_LEAD) return true;
  if (message.to === USER) return true;
  return message.to === LEAD && Object.values(message.recipients).includes("not delivered");
}

/** The chat's rows from the log (oldest first). */
export function chatRows(log: readonly Message[]): ChatRow[] {
  const rows: ChatRow[] = [];
  const bySeq = new Map(log.map((msg) => [msg.seq, msg]));
  let run: Message[] = [];
  const close = () => {
    if (run.length === 0) return;
    let verdict: "ready" | "not ready" | null = null;
    for (const msg of run) verdict = marksOf(msg).verdict ?? verdict;
    rows.push({
      kind: "crew",
      key: run[0]!.seq,
      messages: run,
      verdict,
      failed: run.some((msg) => Object.values(msg.recipients).includes("not delivered")),
    });
    run = [];
  };
  for (const message of log) {
    if (!inFull(message)) {
      run.push(message);
      continue;
    }
    close();
    const asked = message.replyTo == null ? undefined : bySeq.get(message.replyTo);
    rows.push({
      kind: "message",
      message,
      answersYou:
        message.to === USER &&
        message.from !== LEAD &&
        message.from !== MAIN_LEAD &&
        asked?.from === USER,
    });
  }
  close();
  return rows;
}

/**
 * The rows with the opened runs' messages under them. A run is open when any
 * of its messages is in `open`: it keeps its place while it grows.
 */
export function shownRows(rows: readonly ChatRow[], open: ReadonlySet<number>): ShownRow[] {
  return rows.flatMap((row): ShownRow[] => {
    if (row.kind === "message") return [row];
    const isOpen = row.messages.some((msg) => open.has(msg.seq));
    return [
      { ...row, open: isOpen },
      ...(isOpen ? row.messages.map((message) => ({ kind: "crewMessage" as const, message })) : []),
    ];
  });
}

const andList = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What a crew line says: who wrote (in the order they first did) and how many messages. */
export function crewTitle(
  run: readonly Message[],
  label: (name: string) => string,
): { title: string; count: string | null } {
  const messages = run.filter((msg) => !msg.change);
  if (messages.length === 0) {
    const [first] = run;
    const change = run.length === 1 ? first?.change : undefined;
    return {
      title: change
        ? `${label(first!.from)} ${change.action} ${change.member}`
        : `${run.length} crew changes`,
      count: null,
    };
  }
  return {
    title: andList([...new Set(messages.map((msg) => label(msg.from)))]),
    count: messages.length === 1 ? "1 message" : `${messages.length} messages`,
  };
}
