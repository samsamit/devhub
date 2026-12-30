// What both the server and the browser may import without pulling in the
// other's code: no Node modules, no React. A feature's shared files (the
// ones a manifest and its ui/ both reach) import from here, not from
// `@dev-hub/core` (server code) or `@dev-hub/core/client` (React).

export {
  base64Of,
  checkImages,
  fileSizeText,
  FILE_MAX_BYTES,
  FILES_MAX_BYTES,
  FILES_PER_MESSAGE,
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  IMAGES_PER_MESSAGE,
  NewFile,
  NewImage,
  sortAttachments,
  type ImageType,
} from "./attachments.ts";
export { nameLabel } from "./client/labels.ts";
export {
  MAX_RULES,
  MAX_WHEN,
  type Condition,
  type Rule,
  type ToneChoice,
} from "./customisation.ts";
