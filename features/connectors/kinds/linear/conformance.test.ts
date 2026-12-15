// The Linear kind through the conformance suite (connectors.md 12.1), on the fake Linear.

import { conformance } from "../conformance.ts";
import { createFakeLinear } from "./fake-linear.ts";
import { createLinearKind } from "./kind.ts";

const KEY = "lin_api_CONFORMANCEKEY0000000000";

conformance("linear", () => {
  let t = Date.parse("2026-11-30T09:00:00Z");
  const now = () => t;
  const linear = createFakeLinear({ now });
  linear.addKey(KEY, "Ann Example");
  linear.addTeam("ENG", "Engineering");
  return {
    kind: createLinearKind(),
    secret: KEY,
    conn: (secret) => ({
      id: "linear-acme",
      values: {},
      learned: {},
      secret: async () => (secret === null ? null : { reveal: () => secret ?? KEY }),
      fetch: linear.fetch,
      now,
      folder: "/tmp",
    }),
    add: (title) => linear.addIssue("ENG", { title }).id,
    change: (id, title) => {
      t += 60_000;
      linear.edit(id, { title });
    },
    remove: (id) => {
      t += 60_000;
      linear.trash(id);
    },
    failRate: () => linear.fail("rate"),
    failNetwork: () => linear.fail("network"),
  };
});
