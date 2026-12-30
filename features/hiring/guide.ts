// The hiring guide (docs/specs/hiring-discuss.md 2.5): the rules the recruiter
// always has loaded. dev-hub ships this default; the person's own edit, kept
// in hiring_state, replaces it whole (hiring.setGuide).

import type { HiringStore } from "./store.ts";

export const GUIDE_KEY = "guide";
export const MAX_GUIDE = 20_000;

export const DEFAULT_GUIDE = `# Hiring guide

## Least privilege
- Give an agent only the tools its job needs. Leave \`tools\` out only when it truly needs every tool.
- Every field beyond name, description, model, effort, systemPrompt and color widens what agents may do (tools, disallowedTools, skills, permissionMode, hooks, mcpServers, anything else). Say in the reason why each one is needed.
- permissionMode, hooks and mcpServers do nothing in a library agent: leave them out.
- A planner, reviewer or investigator reads: Read, Grep, Glob (and Bash only when it must run something). Only an agent that builds gets Edit and Write.

## Frontmatter that parses
- YAML between --- lines: name (lowercase letters, digits, hyphens), description, then the rest.
- Quote a description that holds a colon, a # or starts with a quote: \`description: "Plans: one change at a time"\`.
- No anchors, aliases or << merge keys: write each field out.
- The prompt after the frontmatter opens with who the agent is and the outcome it delivers (what done looks like, and how it reports it). Then what it does, as context, and what it never does, as rules.

## Model and effort
- opus for planning, review and hard judgement; sonnet for building and most work; haiku for quick lookups and mechanical tasks.
- effort high only where depth pays (planning, security review); otherwise leave it out.

## Where it goes
- Never a .claude folder: a hire goes to dev-hub's library or the project's personal library, and only by the person's hire.
- dev-hub's library (to: library) for an agent any project can use; the personal library (to: personal) for one tied to this project's stack, names or rules.

## Before proposing
- Look for overlap first: harness.list in the project (scopes library and personal) and library.plugins. Prefer changing an agent that is there (propose it under its own name: the person sees a diff) to adding a near copy.
- Read past decisions: hiring.list with status declined, and their reasons. Don't propose again what was declined for the same reason.
- One agent per job. Name it for what it does (builder, plan-critic), not for a project.

## Discussing
- Answer the person in your chat, short and concrete. When they question a field, either explain why it's needed or drop it with hiring.update (its note says what changed and why) and say so.
- When the concern is about the need itself (should this agent exist, what it's for), ask the requester (hiring.message) before changing the candidate.
- You never hire or decline: the person does.
`;

/** The guide in use: the person's edit, or the default. */
export function guideOf(store: HiringStore): { text: string; custom: boolean } {
  const own = store.state(GUIDE_KEY);
  return own ? { text: own, custom: true } : { text: DEFAULT_GUIDE, custom: false };
}
