// Custom's protocol (connectors.md 9.1): one zod schema per verb's answer, so
// a command's output is checked like any kind's. A record that doesn't fit is
// skipped and counted; a page that doesn't fit fails the poll.

import { z } from "zod";

const Name = z.string().regex(/^[a-z0-9_]{1,40}$/);

export const SetupFieldSchema = z.object({
  name: Name,
  label: z.string().min(1).max(100),
  type: z.enum(["text", "secret", "choice", "boolean", "path", "args"]),
  help: z.string().max(300).optional(),
  required: z.boolean().optional(),
  choices: z
    .array(z.object({ value: z.string().max(100), label: z.string().max(100) }))
    .max(50)
    .optional(),
});

const Category = z.enum(["open", "done"]);
const StateSchema = z.object({
  name: z.string().min(1).max(100),
  category: Category,
  position: z.number().optional(),
});

export const Describe = z.object({
  label: z.string().trim().min(1).max(100),
  writes: z.array(z.string().max(80)).max(100),
  comments: z.boolean(),
  rule: z.array(SetupFieldSchema).max(10),
  /** It answers `enrich` too (docs/specs/enrichment.md 3). */
  enriches: z.boolean().optional(),
  catalogue: z
    .array(
      z.object({
        name: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/),
        label: z.string().max(100),
        type: z.enum(["text", "markdown", "number", "date", "list"]),
        words: z.array(z.string().max(40)).max(20).default([]),
      }),
    )
    .max(100)
    .optional(),
});
export type Describe = z.infer<typeof Describe>;

export const Check = z.object({
  account: z.string().max(200),
  canWrite: z.boolean().nullable(),
  note: z.string().max(300).optional(),
});

export const Targets = z.object({
  targets: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        key: z.string().max(40).optional(),
        name: z.string().min(1).max(200),
        states: z.array(StateSchema).max(100).optional(),
      }),
    )
    .max(500),
});

const Json: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(Json),
    z.record(z.string(), Json),
  ]),
);

export const RecordSchema = z.object({
  id: z.string().min(1).max(200),
  version: z.string().min(1).max(200),
  key: z.string().min(1).max(40).optional(),
  url: z.string().max(2_000).optional(),
  title: z.string().max(2_000),
  state: z.object({ name: z.string().min(1).max(100), category: Category }),
  matches: z.boolean(),
  gone: z
    .object({ why: z.enum(["deleted", "moved", "inaccessible"]), note: z.string().max(200) })
    .optional(),
  data: z.record(z.string(), Json),
  details: z
    .array(z.object({ label: z.string().max(40), value: z.string().max(200) }))
    .max(10)
    .optional(),
});

/** A page whose records are checked one by one: those that don't fit are counted, not fatal. */
export const PageSchema = z.object({
  records: z.array(z.unknown()).max(1_000),
  next: z.string().max(1_000).nullable(),
  cursor: z.string().max(1_000).nullable(),
  complete: z.boolean().optional(),
});

export const GetSchema = z.object({
  records: z.array(z.unknown()).max(1_000),
  missing: z.array(z.string()).max(1_000),
});

export const PushSchema = z.object({ record: z.unknown() });

const Comment = z.object({
  id: z.string().min(1).max(200),
  record: z.string().min(1).max(200),
  author: z.string().max(100),
  at: z.string().max(40),
  body: z.string().max(100_000),
});
export const CommentsSchema = z.object({
  comments: z.array(Comment).max(1_000),
  next: z.string().max(1_000).nullable(),
  cursor: z.string().max(1_000).nullable(),
});
export const CommentSchema = z.object({ comment: Comment });

/** `enrich`'s answer: one value per catalogue name, final as printed; null clears it. */
export const EnrichSchema = z.object({
  values: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/), z.string().max(30_000).nullable()),
});

export const ErrorSchema = z.object({
  error: z.object({
    kind: z.enum(["key", "rate", "network", "source"]),
    message: z.string(),
    retryAt: z.string().optional(),
  }),
});
