// What a customisation's `try` verb answers (P8, docs/specs/ticket-integrations.md
// 4): the parts core's generic form shows beside a draft, each in a fixed
// place. Plain labels and values only, so the form stays generic and draws no
// feature's component. Browser-safe: the form imports the type, a feature's
// verb its schema as output.

import { z } from "zod";
import { TONES } from "./customisation.ts";

const line = z.string().max(500);

export const TryResultSchema = z.object({
  error: z
    .object({
      kind: z.string().describe("Why it can't read, as the feature names it (key, network…)."),
      message: line.describe("What went wrong, in plain words."),
      action: line.optional().describe("What the person can do about it."),
    })
    .optional()
    .describe("Set when nothing could be read; the other parts may still be given."),
  summary: line.optional().describe('What was read, e.g. "Read from 5 of ENG\'s issues".'),
  readAt: z.string().optional().describe("When it was read (ISO 8601)."),
  hints: z
    .record(
      z.string(),
      z.record(z.string(), z.object({ text: line, muted: z.boolean().optional() })),
    )
    .optional()
    .describe(
      "By where a pick sits (`field.key`): a line beside each of its names, e.g. the values " +
        "samples hold; muted for a name no sample holds.",
    ),
  suggestions: z
    .record(z.string(), z.array(z.string().max(200)).max(100))
    .optional()
    .describe("By where a text value sits (`field.key`): values to offer while typing."),
  proposed: z
    .object({
      summary: line.describe("What the suggestion changes, in words."),
      document: z.record(z.string(), z.unknown()).describe("The whole suggested document."),
    })
    .optional()
    .describe("A suggested document; nothing saves it until the person does."),
  previewTitle: line.optional().describe("The preview's heading."),
  preview: z
    .array(
      z.object({
        title: line,
        rows: z.array(
          z.object({
            label: line,
            value: z.string().max(2_000),
            now: z.string().max(2_000).optional().describe("What it shows now, when that differs."),
            tone: z.enum(TONES).optional(),
          }),
        ),
        note: line.optional().describe("A muted line under the rows."),
      }),
    )
    .optional()
    .describe("What the draft would make of the samples, one block each."),
  problems: z
    .array(z.object({ message: line, tone: z.enum(["info", "warning", "danger"]) }))
    .optional()
    .describe("What the draft would do wrong; they warn and don't block a save."),
  confirm: z
    .object({ title: line, description: z.string().max(2_000), action: line })
    .optional()
    .describe("What saving this draft does, asked before the save."),
});

export type TryResult = z.infer<typeof TryResultSchema>;
