// Example feature: the smallest feature that passes every architecture check.
// Copy its shape for a new feature; delete it once a real feature exists.

import { defineFeature } from "@dev-hub/core";
import { customisations } from "./customisations.ts";
import { greet } from "./verbs/greet.ts";

export default defineFeature({
  name: "hello",
  description: "An example feature with one verb. It exists to show and test the feature shape.",
  verbs: [greet],
  customisations,
  // Not the user's to switch: Settings leaves it out (it runs only when a list names it).
  internal: true,
});
