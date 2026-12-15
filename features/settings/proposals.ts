// What every settings verb shares (docs/specs/setting-proposals.md): checking
// a proposal's calls against their verbs, the hash an approval pins, expiry,
// superseding and telling the proposer. The verbs to propose are found through
// `ctx.verbs()`: this feature names no other.

import {
  canonicalJson,
  sha256,
  VerbFailure,
  type ProposalField,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import type { z } from "zod";
import {
  HIDDEN,
  type Call,
  type Field,
  type Proposal,
  type ProposalEvent,
  type Shown,
} from "./contract.ts";
import { createSettingsStore, type SettingsStore } from "./store.ts";

/** The feature's clock and the context its start hook got (for messages that outlive a call). */
export type SettingsRuntime = {
  now: () => number;
  /** The feature's own context, from `start`; messages go out through it. */
  home?: VerbContext;
  /** Proposals an approval is applying now: nothing else changes them meanwhile. */
  applying: Set<string>;
};

export const storeOf = (ctx: VerbContext) => createSettingsStore(ctx.db);
export const iso = (rt: SettingsRuntime) => new Date(rt.now()).toISOString();

export function emit(ctx: VerbContext, proposal: Proposal) {
  ctx.emit({ type: "settings.proposalUpserted", proposal } satisfies ProposalEvent);
  return proposal;
}

/** The verbs a proposal may call, by name. */
export const proposableVerbs = (ctx: VerbContext): Verb[] =>
  (ctx.verbs?.() ?? []).filter((v) => v.proposable);

/** A proposal's calls, checked, with what each changes and the settings it touches. */
export type Prepared = { calls: Call[]; shown: Shown[]; settings: string[]; changes: boolean };

const issues = (error: z.ZodError) =>
  error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

const field = (f: ProposalField): Field => ({
  label: f.label,
  current: f.current,
  proposed: f.proposed,
  kind: f.kind ?? "text",
  widens: f.widens ?? false,
  ...(f.pin !== undefined ? { pin: f.pin } : {}),
  ...(f.note !== undefined ? { note: f.note } : {}),
  ...(f.private ? { private: true } : {}),
});

/**
 * A proposal as this caller may read it: an agent gets private current values
 * hidden, and then no hash either (it could guess a hidden value from it; only
 * the person's approval takes one).
 */
export function forCaller(ctx: VerbContext, p: Proposal): Proposal {
  if (ctx.caller !== "agent" || !p.shown.some((s) => s.fields.some((f) => f.private))) return p;
  return {
    ...p,
    hash: "",
    shown: p.shown.map((s) => ({
      ...s,
      fields: s.fields.map((f) => (f.private ? { ...f, current: HIDDEN } : f)),
    })),
  };
}

/**
 * Checks each call as a proposal holds it: a proposable verb, input its own
 * schema takes (a project field filled in with, or naming, the proposal's
 * project), and a description its feature gives; at least one field changes.
 * Throws VerbFailure saying what is wrong.
 */
export async function prepare(
  ctx: VerbContext,
  projectId: string,
  calls: readonly Call[],
  options: { requireChange?: boolean } = {},
): Promise<Prepared> {
  const out: Prepared = { calls: [], shown: [], settings: [], changes: false };
  for (const [i, call] of calls.entries()) {
    const at = calls.length > 1 ? `call ${i + 1} (${call.verb})` : call.verb;
    const verb = ctx.verb?.(call.verb);
    if (!verb?.proposable) {
      throw new VerbFailure(
        `${at}: ${verb ? "isn't proposable" : "there is no such verb"}; settings.proposable ` +
          "lists the verbs a proposal may call",
      );
    }
    const input: Record<string, unknown> = { ...call.input };
    const projectField = typeof verb.scope === "object" ? verb.scope.project : undefined;
    if (projectField) {
      input[projectField] ??= projectId;
      if (input[projectField] !== projectId) {
        throw new VerbFailure(
          `${at}: it names project ${String(input[projectField])}, but the proposal is for ` +
            `${projectId}; propose it in that project`,
        );
      }
    }
    // A field dev-hub fills in itself (an expected pin, say) is never the proposer's.
    const shape = (verb.input as { shape?: Record<string, { meta?: () => unknown }> }).shape ?? {};
    for (const key of Object.keys(input)) {
      if ((shape[key]?.meta?.() as { internal?: boolean } | undefined)?.internal) {
        throw new VerbFailure(`${at}: ${key} is dev-hub's own to fill in; leave it out`);
      }
    }
    const parsed = verb.input.safeParse(input);
    if (!parsed.success) throw new VerbFailure(`${at}: ${issues(parsed.error)}`);
    const description = await verb.proposable.describe(parsed.data, ctx).catch((error: unknown) => {
      if (error instanceof VerbFailure) throw new VerbFailure(`${at}: ${error.message}`);
      throw error;
    });
    out.calls.push({ verb: verb.name, input: parsed.data as Record<string, unknown> });
    out.shown.push({
      verb: verb.name,
      title: description.title,
      fields: description.fields.map(field),
    });
    const setting = verb.proposable.setting(parsed.data);
    // Each call is described against today's values: a second call to the same setting
    // would be shown against a state the first one changes.
    const twice = out.settings.indexOf(setting);
    if (twice !== -1) {
      throw new VerbFailure(
        `${at}: call ${twice + 1} changes the same setting; put both changes in one call`,
      );
    }
    out.settings.push(setting);
  }
  out.changes = out.shown.some((s) => s.fields.some((f) => f.current !== f.proposed));
  if (!out.changes && options.requireChange !== false) {
    throw new VerbFailure("nothing would change: every value is already as proposed");
  }
  return out;
}

/** What an approval pins: the proposal, its revision, its calls and all it shows. */
export const hashOf = (
  id: string,
  revision: number,
  calls: readonly Call[],
  shown: readonly Shown[],
) => sha256(canonicalJson({ id, revision, calls, shown }));

/** The proposal in this project, or VerbFailure. */
export function proposalIn(store: SettingsStore, projectId: string, id: string): Proposal {
  const p = store.get(id);
  if (!p || p.projectId !== projectId) {
    throw new VerbFailure(`there is no proposal "${id}" in project ${projectId}`);
  }
  return p;
}

/** Refuses unless it waits and no approval is applying it. */
export function mustWait(rt: SettingsRuntime, p: Proposal): void {
  if (p.status !== "waiting") throw new VerbFailure(`the proposal is ${p.status}, not waiting`);
  if (rt.applying.has(p.id)) throw new VerbFailure("the person is approving it right now");
}

/** Who may revise or withdraw it: the caller that proposed it, from the same session. */
export function mustBeProposer(ctx: VerbContext, p: Proposal): void {
  const same =
    (ctx.caller ?? "user") === p.proposedBy && (ctx.session ?? null) === p.proposerSession;
  if (!same) {
    throw new VerbFailure(
      "only the session that proposed it may revise or withdraw it; propose anew instead " +
        "(a newer proposal for the same setting replaces it)",
    );
  }
}

/** The calls in words, for a message: their titles. */
export const titles = (p: Proposal) => p.shown.map((s) => s.title).join("; ");

/** Sessions whose `claude` runs or waits loaded: a message reaches them without resuming one. */
const LIVE = new Set(["starting", "running", "waiting", "idle"]);

/**
 * Tells the proposing session, best effort, through the feature's own context
 * (a message from "dev-hub settings"). `wake`: the outcome of the person's own
 * click (approved, declined), sent even to a stopped session, which resumes
 * it. Otherwise (expired, superseded) only to a live one: dev-hub resumes no
 * session by itself; the agent finds the state in settings.proposals.
 */
export async function tell(
  rt: SettingsRuntime,
  ctx: VerbContext,
  p: Proposal,
  text: string,
  options: { wake: boolean },
): Promise<void> {
  const via = rt.home ?? ctx;
  const id = p.proposerSession;
  if (!id || !via.verb?.("sessions.send")) return;
  try {
    if (!options.wake) {
      const { sessions } = (await via.call!("sessions.list", {})) as {
        sessions: { id: string; status: string }[];
      };
      const status = sessions.find((s) => s.id === id)?.status;
      if (!status || !LIVE.has(status)) return;
    }
    await via.call!("sessions.send", { id, text, from: "dev-hub settings" });
  } catch {
    // Best effort: a gone session hears nothing.
  }
}

/**
 * Expires every waiting proposal whose time is up, and tells each live
 * proposer in the background (nothing waits for a message).
 */
export function expireDue(rt: SettingsRuntime, ctx: VerbContext): void {
  const store = storeOf(ctx);
  const at = iso(rt);
  for (const id of store.due(at)) {
    if (rt.applying.has(id)) continue;
    const p = store.decide(id, "expired", at);
    if (!p) continue;
    emit(ctx, p);
    void tell(
      rt,
      ctx,
      p,
      `[settings] Your proposal ${p.id} (${titles(p)}) expired: the person didn't answer ` +
        "within 7 days. Nothing changed. Propose it again if it still matters.",
      { wake: false },
    );
  }
}

/** A proposal as reads give it: one whose time is up reads expired before the sweep stores it. */
export const asOfNow = (rt: SettingsRuntime, p: Proposal): Proposal =>
  p.status === "waiting" && p.expiresAt <= iso(rt) ? { ...p, status: "expired" } : p;

/**
 * Whether only current values differ between what was shown and what is
 * now: the same calls, titles, labels, kinds, proposed values, widening and
 * pins. Then the card may show the new diff; any other difference (a
 * command's file changed) needs the agent's revision.
 */
export function onlyCurrentMoved(was: readonly Shown[], now: readonly Shown[]): boolean {
  const strip = (shown: readonly Shown[]) =>
    canonicalJson(shown.map((s) => ({ ...s, fields: s.fields.map(({ current: _c, ...f }) => f) })));
  return strip(was) === strip(now);
}

/** The proposing session's title, for the card; null outside sessions. */
export async function sessionTitle(ctx: VerbContext): Promise<string | null> {
  if (!ctx.session || !ctx.verb?.("sessions.list")) return null;
  try {
    const { sessions } = (await ctx.call!("sessions.list", {})) as {
      sessions: { id: string; title: string }[];
    };
    return sessions.find((s) => s.id === ctx.session)?.title?.trim() || null;
  } catch {
    return null;
  }
}
