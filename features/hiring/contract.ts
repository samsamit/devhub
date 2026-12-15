// The shared contract for hiring: what the server sends and the UI shows.
// Server and UI both import these schemas (D13: events carry the changed item).

import { z } from "zod";

export const Destination = z
  .enum(["library", "personal"])
  .describe(
    "Where a hire goes: library, dev-hub's library (every project's sessions load it); " +
      "personal, the project's personal library (only that project's sessions, kept out of " +
      "the repo). Never a .claude folder.",
  );
export type Destination = z.infer<typeof Destination>;

export const CandidateStatus = z
  .enum(["waiting", "hired", "declined"])
  .describe(
    "waiting: for the person's hire or decline, and no file exists; hired: written as an " +
      "agent file; declined: dropped, with the person's reason if they gave one.",
  );
export type CandidateStatus = z.infer<typeof CandidateStatus>;

export const Ask = z.object({
  field: z.string().describe("A frontmatter field that decides what agents may do."),
  value: z.string().describe("Its value as YAML, for showing."),
  note: z
    .string()
    .nullable()
    .describe("What to know about it, e.g. that Claude Code ignores it in library agents."),
});
export type Ask = z.infer<typeof Ask>;

export const Author = z
  .enum(["person", "recruiter", "requester"])
  .describe(
    "Who wrote a thread entry: the person; the recruiter (dev-hub's hiring agent); or the " +
      "requester (the session that asked for the candidate). Set from the call, never the input.",
  );
export type Author = z.infer<typeof Author>;

export const Candidate = z.object({
  id: z.string().describe("The candidate's id."),
  projectId: z
    .string()
    .describe("The project it was proposed in; a personal hire goes to its personal library."),
  name: z.string().describe("The agent's name (its file's name)."),
  description: z.string().nullable().describe("The agent's description, from its frontmatter."),
  model: z.string().nullable().describe("Its model, when the file names one."),
  effort: z.string().nullable().describe("Its effort, when the file names one."),
  content: z
    .string()
    .describe("The whole agent file: YAML frontmatter, then the prompt. Hired, what was written."),
  reason: z.string().describe("Why the proposer wants it hired."),
  to: Destination,
  status: CandidateStatus,
  revision: z
    .number()
    .int()
    .describe("Bumped by each hiring.update; a hire names the revision the person saw."),
  asks: z
    .array(Ask)
    .describe(
      "The fields it asks for that widen what agents may do; only the person grants them, " +
        "by hiring.",
    ),
  proposedBy: z.enum(["user", "agent"]).describe("Who proposed it."),
  declineReason: z.string().nullable().describe("The person's reason for declining, if given."),
  hiresAs: z
    .string()
    .describe(
      "The name sessions would load it by when hired to its destination (dev-hub:<name> or " +
        "personal:<name>): a room's role.",
    ),
  hiredAs: z
    .string()
    .nullable()
    .describe("Hired, its name as sessions load it: dev-hub:<name> or personal:<name>."),
  createdAt: z.string().describe("ISO timestamp."),
  updatedAt: z.string().describe("ISO timestamp of the last change."),
  decidedAt: z.string().nullable().describe("When it was hired or declined."),
  requestId: z.string().nullable().describe("The brief it answers (hiring.request), if any."),
});
export type Candidate = z.infer<typeof Candidate>;

export const ThreadEntry = z.object({
  id: z.string().describe("The entry's id."),
  candidateId: z.string().describe("The candidate it belongs to."),
  revision: z.number().int().describe("The candidate's revision when it was written."),
  author: Author,
  sessionId: z.string().nullable().describe("The agent's session; null for the person."),
  part: z
    .string()
    .nullable()
    .describe("The part it is about: a frontmatter field (e.g. tools) or `line N`; null: all."),
  quote: z.string().nullable().describe("That part's text at the revision, for showing."),
  text: z.string().describe("What was said."),
  createdAt: z.string().describe("ISO timestamp."),
});
export type ThreadEntry = z.infer<typeof ThreadEntry>;

export const RequestStatus = z
  .enum(["open", "proposed", "closed"])
  .describe(
    "open: the recruiter hasn't proposed for it yet; proposed: a candidate answers it; " +
      "closed: that candidate was hired or declined.",
  );
export type RequestStatus = z.infer<typeof RequestStatus>;

export const Request = z.object({
  id: z.string().describe("The brief's id."),
  projectId: z.string().describe("The project the agent is wanted for."),
  requesterSession: z.string().nullable().describe("The session that asked; null for the person."),
  requesterTitle: z.string().nullable().describe("That session's title when it asked."),
  need: z.string().describe("What the agent is needed for."),
  context: z.string().nullable().describe("What the recruiter should know."),
  constraints: z.string().nullable().describe("Limits the agent must keep."),
  to: Destination.nullable().describe("The destination the requester suggests, if any."),
  status: RequestStatus,
  candidateId: z.string().nullable().describe("The candidate proposed for it."),
  createdAt: z.string().describe("ISO timestamp."),
  updatedAt: z.string().describe("ISO timestamp."),
});
export type Request = z.infer<typeof Request>;

export type HiringEvent =
  | { type: "hiring.upserted"; candidate: Candidate }
  | { type: "hiring.threadAdded"; entry: ThreadEntry }
  | { type: "hiring.requestUpserted"; request: Request }
  | { type: "hiring.recruiterChanged"; sessionId: string | null };

/** The plugin name each destination's agents load under (library/library.ts). */
export const PLUGIN_NAME: Record<Destination, string> = {
  library: "dev-hub",
  personal: "personal",
};

/** The verbs whose tool calls show the hiring card in a chat. */
export const CARD_VERBS = ["hiring.propose", "hiring.update"] as const;
