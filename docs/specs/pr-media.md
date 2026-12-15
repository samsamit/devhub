# Media in a PR's text (spec, T-71)

The Pull request tab shows the images, GIFs and videos a PR's description,
comments, reviews and review-thread comments embed, as GitHub does. Until now
core's `Markdown` showed every image as its alt text and a link
(ticket-page.md 6.1). This keeps that for everything outside a short allowlist
of GitHub media sources.

## 1. What counts as media

In a body (outside code), pulls finds:

- a Markdown image `![alt](url)`;
- an HTML `<img src alt>` or `<video src>` tag, as GitHub's paste writes them
  (only `src` and `alt` are read; the tag itself is never rendered);
- a line that is nothing but a URL of an allowed source (GitHub renders a bare
  `user-attachments/assets/<id>` line as an image or a player);
- a link `[text](url)` to an allowed video file (`.mp4`, `.webm`, `.mov`):
  the link stays, and the player shows under its line.

Each becomes a Markdown image before rendering; everything else renders as
before. Core's `Markdown` gets one option, `media(src, alt)`: for external
text, the feature's renderer for an image; it returns null for a URL it
doesn't show, and core falls back to alt text and a link.

## 2. The allowlist (sources)

| URL | Read how |
| --- | --- |
| `https://github.com/user-attachments/assets/<uuid>` | upload |
| `https://github.com/<o>/<r>/assets/<n>/<uuid>` | upload |
| `https://private-user-images.githubusercontent.com/<n>/<…>-<uuid>.<ext>?jwt=…` | upload (by its uuid; the jwt in the text has expired) |
| `https://github.com/<o>/<r>/raw/<ref>/<path>`, `…/blob/<ref>/<path>?raw=true`, `https://raw.githubusercontent.com/<o>/<r>/<ref>/<path>` | the PR's own repo: file; another repo: anonymous from `raw.githubusercontent.com` |
| `https://user-images.githubusercontent.com/…` | anonymous |

Anything else (other hosts, `camo`, `http:`, data URLs, SVG) stays a link.

## 3. Fetching (server side, `pulls.media`)

The browser never fetches media from GitHub: `pulls.media` (read, `scope:
{ project }`, input `{ projectId, number, url }`) reads it on the server and
gives `{ type, size, data }` (base64); the browser turns it into a `blob:`
URL. dev-hub still never reads gh's token (pr-state.md 4): every
authenticated read goes through the person's `gh`, and what it gives back for
the bytes is a short-lived signed URL that GitHub itself hands to whoever may
see the file.

- **Upload** (pasted into a PR or comment, private repos too): GitHub's
  GraphQL `bodyHTML` of the PR (description, comments, reviews, review
  comments) carries each upload as a signed
  `private-user-images.githubusercontent.com` URL that works without sign-in
  for 5 minutes (only from an `src` or `href`: the same address as text is
  not taken). One query per PR (about 2–6 points) gives every upload's
  signed URL by its uuid, kept in memory 4 minutes and never in an answer,
  event, error or log; the server fetches it at once, anonymously. An upload
  not in the PR's own text is not fetched ("not in this PR").
- **File** (a file of the PR's repo, e.g. a `pr-media` branch): REST
  `gh api -i --method GET repos/<o>/<r>/contents/<path>?ref=<ref>`
  (`restGet`'s second allowed path; owner, repo, ref and path in GitHub's
  characters, no `..`, no `%` left after decoding). Its JSON gives the file's
  `size` (refused before any download when past the cap) and a `download_url`
  on `raw.githubusercontent.com` (`media.githubusercontent.com` for a Git LFS
  file) with a short-lived token, fetched at once,
  anonymously, and never kept. `raw/<ref>/<path>` is ambiguous for a ref with
  `/`: up to three splits are tried, stopping at the first answer that isn't
  404.
- **Anonymous**: `fetch` with no cookies and no auth header, `redirect:
  "manual"`, following at most 3 redirects and each only to an allowed media
  host (`*.githubusercontent.com`, `github.com`); 20 s timeout.
- **Budget** (ticket-page.md 6.1): before asking GitHub, `poller.limit(repo)`
  refuses with its words; the `bodyHTML` query's budget is noted
  (`poller.noted`) and a GhError becomes `poller.failureWords`, as
  pulls.fileAt does. The query lives in `media.ts` through `graphql()`, so the
  query-only guard and its test cover it.
- **Injection** (pr-state.md 8): `createPullsFeature({ gh, git, clock, fetch
  })`; the real fetch throws under Vitest, as connectors' does. The fake
  GitHub serves its own media through `fake.fetch` and the contents path, and
  `pnpm demo` passes it.

No dev-hub cookie, header or token goes anywhere: the anonymous fetch sends
none, and gh talks only to GitHub's API. A failure names the URL the person's
text gave, never a signed one.

## 4. Type and size

- The type is read from the bytes (magic numbers), never from a header or an
  extension: PNG, JPEG, GIF, WebP → that `image/*`; an ISO media file (`ftyp`)
  → `video/mp4`; WebM (EBML) → `video/webm`. Anything else (SVG, HTML, a
  zip) is refused: "not an image or video dev-hub shows".
- Caps: an image 10 MB, a video 20 MB (GitHub's own upload limits are 10 MB
  for images and for videos on free plans); a read stops as soon as it passes
  the cap (the stream is aborted) and says "too large to show here (over
  20 MB): open it on GitHub". The type is known from the first bytes, so the
  cap that applies is known before the rest is read.
- What was read is kept in memory, at most 48 entries and 64 MB, by repo and
  URL, for 10 minutes (a branch's file may change).
- Calls meanwhile share one read per URL; at most 3 downloads run together.
  Like pulls.pullRequest's reads, media's gh calls run beside the poll, not
  in its one-call-per-repo queue.
- An upload missing from a PR's cached links reads them again (a newer
  comment), at most once every 30 s per PR, so made-up links can't spend the
  budget.

## 5. The verb and agents

`pulls.media` is `agents: false`, as `projects.paths`' are: it shows things
on the person's own screen, and megabytes of base64 in an agent's context
help nobody. An agent reads the same text and URLs through
`pulls.pullRequest`. (`sessions.attachment` gives an agent its own chat's
images; that is a different case.)

## 6. The view

- An image fits the pane's width (`max-w-full h-auto`, never wider than its
  own size, or the `width` GitHub's `<img>` tag gave, as a halved retina
  shot) and is a button: a click opens it full size in a Dialog whose header
  row (the alt text, Close) stays above the one box that scrolls the image.
  The pane keeps one vertical scroller (T-36). The tag's size rides in the
  Markdown image's title, and the loading box keeps that room.
- A video is a plain `<video controls muted preload="metadata"
  playsinline>`: no autoplay, sound off until the person turns it on.
- Media is read only when it nears the view (IntersectionObserver), so a long
  PR costs nothing until scrolled to.
- While reading: a muted box with the alt text. On failure (refused, too
  large, not in the PR, GitHub unreachable, or bytes the browser can't
  decode): the old fallback (alt text and link) plus a short reason, and Try
  again where a second read may help (not for a missing file, a refused type
  or size). Under the link a player follows, the fallback names no link again.
- The browser keeps the last 40 read media as blob URLs and revokes the ones
  it drops. `PrView` provides the PR (repo, number) through a React context,
  so the Conversation and Files changed threads need no new props.

## 7. Tests

- Pure (pulls): the source rules for each row of section 2 and refusals
  (other hosts, http, `..`, odd refs); the text rewrite (Markdown image,
  `<img>`, `<video>`, bare line, video link; nothing in code); the type sniff.
- Verb seam (`pulls.media` on the fake GitHub): an upload resolves through
  `bodyHTML` and fetches the signed URL with no auth; one `bodyHTML` query
  serves several uploads; a `pr-media` file reads through the contents GET; a
  ref with `/`; a redirect to a host off the list is refused; the size cap; a
  non-media type is refused; an agent caller is refused; under the budget
  floor nothing is asked.
- UI: the description shows an image and a video from `pulls.media`; a click
  opens full size; a failed read shows the reason and the link.

## 8. Slices

1. Server: sources, fetch, sniff, caps, cache, `pulls.media`.
2. UI: core `Markdown`'s `media` option, the text rewrite, the image, video,
   full-size view and failures, core and docs updated (ticket-page.md 6.1, the inventory
   entry, Markdown's header), in the description, comments, reviews and
   review threads (Conversation and Files changed).

## 9. Not in scope

Images from other hosts (via `camo`), SVG, audio, captions; media in commit
messages or check output.
