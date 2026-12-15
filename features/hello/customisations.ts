// Example customisations (P8): the shape a feature follows to let a project
// shape it. `words` is a list of records; `greeting` reads its parts and
// condition subjects from those records, so a word added to `words` can show
// in a greeting and be tested in its "Only when" conditions.

import type { Customisation } from "@dev-hub/core";

const fromWords = {
  customisation: "words",
  list: "words",
  name: "name",
  label: "label",
  prefix: "word.",
  type: "type",
  options: "options",
};

export const customisations: Customisation[] = [
  {
    name: "words",
    label: "Words",
    description: "The words a greeting can use.",
    schema: {
      words: {
        kind: "records",
        key: "name",
        label: "Words",
        fields: {
          name: { kind: "text", format: "name", label: "Name" },
          label: { kind: "text", label: "Label" },
          type: { kind: "enum", values: ["text", "choice"], label: "Type" },
          options: { kind: "text", label: "Options" },
        },
      },
    },
    default: {
      words: [
        { name: "mood", label: "Mood", type: "choice", options: "calm, cheerful" },
        { name: "note", label: "Note", type: "text", options: "" },
      ],
    },
  },
  {
    name: "greeting",
    label: "Greeting",
    description: "What a greeting shows, in which order, and when.",
    schema: {
      shows: { kind: "conditions", label: "Shows" },
      ending: { kind: "enum", values: ["!", "."], label: "Ending" },
      loud: { kind: "boolean", label: "Loud" },
      signed: { kind: "text", label: "Signed" },
    },
    default: {
      shows: ["name", { part: "word.mood", when: [{ on: "word.mood", empty: false }] }],
      ending: "!",
      loud: false,
      signed: "",
    },
    parts: { fixed: ["name"], fromRecords: fromWords },
    subjects: {
      fixed: [{ name: "name", type: "text", label: "Name" }],
      fromRecords: { ...fromWords, types: { text: "text", choice: "choice" } },
    },
  },
];
