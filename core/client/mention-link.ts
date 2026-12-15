// The `devhub:` link of the mention a chip draws, for its menu's Copy link:
// `Mention` and the Markdown renderer provide it around the kind's chip, so a
// kind's chip never builds its own link.

import { createContext } from "react";

export const MentionLinkContext = createContext<string | null>(null);
