// What the Data connectors page, a project's Ticket source part and the
// project's mark share: the ids, a kind's mark, and how a link's status and
// entry rule read in plain words.

import { openSettings, projectSettingsItem, SETTINGS_PROJECT_SETTINGS } from "@dev-hub/core/client";
import { PlugIcon, TerminalIcon, TicketsIcon } from "lucide-react";
import type { Field, Link } from "../contract.ts";
import type { Rule } from "./data.ts";

/** Settings, Data connectors. */
export const CONNECTORS_SETTINGS = "connectors";
/** The page's items: adding (a kind picker, then `new:<kind>`), editing, a key, linking a project. */
export const ITEMS = {
  add: "new",
  addKind: (kind: string) => `new:${kind}`,
  edit: (id: string) => `edit:${id}`,
  key: (id: string) => `key:${id}`,
  link: "link",
} as const;
/** A project's Ticket source part in its settings, and its field mapping (core's form). */
export const PROJECT_PART = "connectors.source";
export const MAPPING_PART = "connectors.mapping";

/** Opens a project's Ticket source part, or its field mapping. */
export const openProjectSource = (projectId: string, part = PROJECT_PART) =>
  openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(projectId, part));

/** A kind's 16px mark: Linear's tickets, a Custom command's terminal. */
export function KindMark({ kind, className }: { kind: string; className?: string }) {
  const Icon = kind === "linear" ? TicketsIcon : kind === "custom" ? TerminalIcon : PlugIcon;
  return <Icon className={className} aria-hidden />;
}

/** Seconds, minutes or hours ago, in the fewest words. */
export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export type Status = {
  /** Whether it syncs: a quiet line when it does, a warning when not. */
  ok: boolean;
  /** One short label: "Synced", "Not syncing". */
  label: string;
  /** The line under it, in plain words. */
  detail: string;
  /** What fixes it, when the person can. */
  action?: "key" | "sync";
};

/** A link's status as people read it, named by its source's label. */
export function statusOf(l: Link, now: number): Status {
  const counts = `${l.tickets} ticket${l.tickets === 1 ? "" : "s"}${
    l.detached ? ` · ${l.detached} detached` : ""
  }`;
  if (l.error) {
    const next = l.retryAt ? `; trying again at ${clock(l.retryAt)}` : "";
    const detail =
      l.errorKind === "key"
        ? `${l.error}. Syncing stopped until the key is replaced.`
        : l.errorKind === "rate"
          ? `${l.label}'s rate limit${next}.`
          : l.errorKind === "network"
            ? `${l.label} can't be reached${next}.`
            : `${l.error}${next}.`;
    return {
      ok: false,
      label: "Not syncing",
      detail,
      action: l.errorKind === "key" ? "key" : "sync",
    };
  }
  if (!l.syncedAt) return { ok: true, label: "Syncing", detail: "The first sync is under way." };
  return { ok: true, label: "Synced", detail: `Synced ${ago(l.syncedAt, now)} · ${counts}` };
}

/**
 * An entry rule in words, from the connection's rule fields: a choice by its
 * label, a text by its field ("Only issues with the label: bug"), a switch by
 * its field when on. "Every open record" when it narrows nothing.
 */
export function ruleText(fields: readonly Field[], rule: Rule): string {
  const parts = fields.flatMap((f) => {
    const v = rule[f.name];
    if (v === undefined || v === "" || v === false) return [];
    if (f.type === "choice") return [f.choices?.find((c) => c.value === v)?.label ?? String(v)];
    if (f.type === "boolean") return [f.label];
    return [`${f.label}: ${String(v)}`];
  });
  return parts.length > 0 ? parts.join(", ") : "Every open record";
}
