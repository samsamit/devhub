// What both the server and the browser may import without pulling in the
// other's code: no Node modules, no React. A feature's shared files (the
// ones a manifest and its ui/ both reach) import from here, not from
// `@dev-hub/core` (server code) or `@dev-hub/core/client` (React).

export { nameLabel } from "./client/labels.ts";
export {
  MAX_RULES,
  MAX_WHEN,
  type Condition,
  type Rule,
  type ToneChoice,
} from "./customisation.ts";
