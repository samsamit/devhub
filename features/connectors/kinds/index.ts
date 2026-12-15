// The kinds dev-hub can connect to (connectors.md 2): adding one is a folder
// under kinds/ and a line here. No kind registry exists outside this feature.

import type { Connector } from "../engine/kind.ts";
import { createCustomKind } from "./custom/kind.ts";
import { createLinearKind } from "./linear/kind.ts";

/** A fresh set of kinds: each keeps its own state (Linear's rate notes) per feature instance. */
export const createKinds = (): Connector[] => [createLinearKind(), createCustomKind()];
