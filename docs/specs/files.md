# Core's file store (spec, T-98)

Files a feature keeps for one of its own items, such as a page's video or a
screenshot. They live in dev-hub's data folder, so they outlive the worktree
they came from. The full design is the T-98 spec page; this is what the code
holds to. T-50 (chat attachments) builds on it through named copies (1).

## 1. The store (`core/files.ts`)

- **Root**: handed in. `app/server.ts` opens the store on
  `$DEV_HUB_HOME/files` through `createHub({ filesRoot })`; tests use a temp
  folder. A hub given no root has no store, and `ctx.files` is unset. Core
  never finds a folder by itself.
- **Layout**: `<root>/<feature>/<owner>/<id>`. The owner is one of the
  feature's items (`[\w-]{1,80}`), and the id is random. The name, cleaned by
  `safeFileName`, is kept only in core's table `hub_files` (id, feature,
  owner, name, type, size, created_at), unique on (feature, owner, name).
  A name is never a path. So on macOS, where the disk ignores case, names
  that differ only in case or Unicode form never share a file, and a remove
  or replace never deletes another id's bytes (review of slice 1).
- **`ctx.files`**: kept to the verb's own feature (its name's first part) or
  to the manifest's feature in `start` and `on`, as `ctx.secrets` is. Core's
  own verbs get none.
  - `put(owner, name, { path } | { bytes }, { maxBytes, mediaOnly })`
    replaces a file that has the same name.
  - `list(owner)`, `read(owner, name)` (the bytes; refused when gone),
    `remove(owner, name)`, `removeOwner(owner)`.
- **Writing**: the bytes go to a temp file in the owner's folder (`wx`,
  0600), are renamed to the new id's path, and then the row is committed.
  Only after that commit does a replaced id's file go; a failed commit
  removes the new file. An id's bytes never change. A `path` source is opened
  with `O_NOFOLLOW | O_NONBLOCK`, so a FIFO can't block the open, and it must
  be a regular file. The caller decides which folders it may read from.
  Refused: an empty file, one past `maxBytes` (checked before reading and
  again while copying), and, with `mediaOnly`, anything that isn't an image
  or a video.
- **Types**: `sniffMedia` reads the type from the bytes, never from a name:
  PNG, JPEG, GIF, WebP, MP4 (`ftyp`, but not QuickTime, HEIF/AVIF stills or
  M4A audio) and WebM
  (EBML with the doctype `webm`). Anything else is stored as
  `application/octet-stream` and is never served.
- **Start-up check** (`check`, run by `createHub`): removes the entries in an
  owner folder that have no row (a write that was cut off), and the rows
  whose file is gone (ENOENT only). It goes only into real folders named like
  a feature and an owner, never through a link.
- **Named copies (T-50, `ctx.files.copies`)**: a copy an agent reads by
  path, apart from the files above. It lives at
  `<root>/_copies/<feature>/<owner>/<name>`, keeping its name and
  extension, because Claude Code picks its reader (PDF, image, notebook) by
  the extension and the person reads the path. `put` makes the name safe
  (`safeFileName`) and numbers it when it is taken (`notes-2.md`; on macOS
  `Notes.md` too), writes with `wx` and 0600, and refuses an empty file or
  one past `maxBytes`. There is no table: the folder is the truth.
  `folder(owner)` is the folder to hand Claude as `additionalDirectories`;
  `remove` and `removeOwner` delete; `sweep(olderThanMs)` deletes copies by
  age and the owner folders left empty. An agent may write into that folder, so
  `check` never goes into `_copies` (not a feature's name) and nothing there
  is ever served.

## 2. The route

`GET /api/files/:id` (and `HEAD`) in `core/server.ts`. It is a byte route,
like the fonts; no verb maps to it.

- It serves only a file whose sniffed type is an image or video and whose
  feature is running; anything else is a 404.
- The id is a random UUID, and knowing it is the capability. A page's frame
  is an opaque origin: it can't send the pairing header, and its loads are
  cross-site. So neither is asked for. Core's local-host check still applies.
- Ranges: one `bytes=a-b`, `a-` or `-n` gives 206; one outside the file gives
  416. Several ranges, or an end before the start, are answered with the
  whole file (RFC 9110).
- Headers: the sniffed `content-type`, `x-content-type-options: nosniff`,
  `content-security-policy: default-src 'none'; sandbox`,
  `content-disposition: inline` and `cache-control: private,
  max-age=31536000, immutable`. It never redirects: a CSP checks paths only
  until a redirect.
