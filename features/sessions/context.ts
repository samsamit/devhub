// The session's context provider (docs/specs/context-picker.md 4): a session
// the person attaches to a message, read by core's hub.context. Its own words
// and Claude's only: no tool output, and nothing of its provider, account,
// config folder or environment.

import type { ContextProvider } from "@dev-hub/core";
import type { ChatItem, SessionSummary } from "./chat.ts";
import type { HostOf } from "./host.ts";

const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const ASK_MAX = 1_500;
const REPLY_MAX = 3_000;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();

/** The files its Edit and Write calls touched, in order, each once. */
function editedFiles(items: readonly ChatItem[]): string[] {
  const files = new Set<string>();
  for (const item of items) {
    if (item.kind !== "tool" || !EDITS.has(item.name)) continue;
    const path = item.input.file_path ?? item.input.notebook_path;
    if (typeof path === "string" && path) files.add(path);
  }
  return [...files];
}

function head(session: SessionSummary, items: readonly ChatItem[]): string {
  const facts = [
    `status: ${session.status}`,
    session.gitBranch ? `branch: ${oneLine(session.gitBranch)}` : null,
    session.kind === "subagent" ? "a subagent" : null,
    `started ${session.createdAt.slice(0, 16).replace("T", " ")}`,
  ].filter(Boolean);
  const files = editedFiles(items);
  return (
    `Session ${JSON.stringify(oneLine(session.title))} (${facts.join(", ")})` +
    (files.length > 0 ? `\nFiles it edited: ${files.join(", ")}` : "")
  );
}

const said = (item: ChatItem) =>
  item.kind === "user"
    ? `### ${item.from ? oneLine(item.from) : "The person"}\n${item.text.trim()}`
    : item.kind === "assistant"
      ? `### Claude\n${item.text.trim()}`
      : null;

export const sessionContext = (hostOf: HostOf): ContextProvider => ({
  kind: "session",
  read: async ({ target }, mode, ctx) => {
    const host = hostOf(ctx);
    if (!host.find(target)) return null;
    const { session, items } = host.transcript(target);
    const top = head(session, items);
    if (mode === "full") {
      const log = items.map(said).filter((s) => s !== null);
      return { title: session.title, text: [top, ...log].join("\n\n") };
    }
    const ask = items.findLast((i) => i.kind === "user");
    const reply = items.findLast((i) => i.kind === "assistant" && i.text.trim() !== "");
    const parts = [top];
    if (ask?.kind === "user" && ask.text.trim()) {
      parts.push(`## The last message to Claude\n${clip(ask.text.trim(), ASK_MAX)}`);
    }
    if (reply?.kind === "assistant") {
      parts.push(`## Claude's last reply\n${clip(reply.text.trim(), REPLY_MAX)}`);
    }
    return { title: session.title, text: parts.join("\n\n") };
  },
});
