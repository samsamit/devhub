---
status: proposed 2026-12-03 (T-6), approved with the pages spec by the person
---

# Agent pages run in a sandboxed frame with no scripts of their own

The `pages` feature (`docs/specs/pages.md`) shows HTML an agent wrote inside
dev-hub. An agent can be prompt-injected, so its HTML is untrusted. dev-hub's
own origin holds everything: the verbs (including approve and user-only ones),
the event socket that carries every session's messages, and the person's
layout. This is hard to reverse: once pages rely on scripts or on dev-hub's
origin, taking that away breaks every page written since.

## Decision

A page is rendered by dev-hub's browser code into an `<iframe srcdoc>` with:

1. **`sandbox="allow-scripts"` and nothing else.** Without `allow-same-origin`
   the frame's origin is opaque: it can't read the app's DOM, storage or
   cookies. Without `allow-forms`, `allow-popups`, `allow-modals`,
   `allow-top-navigation` and `allow-downloads` it can't submit forms, open
   windows or dialogs, move the app or save files. `allow=""` denies every
   permission-policy feature; `referrerpolicy="no-referrer"`.
2. **A Content Security Policy as the first element of the page's `<head>`**,
   written by dev-hub before any agent content:
   `default-src 'none'; script-src 'nonce-N'; style-src 'unsafe-inline';
   img-src data:; font-src data:; connect-src 'none'; frame-src 'none';
   child-src 'none'; worker-src 'none'; object-src 'none'; media-src 'none';
   manifest-src 'none'; base-uri 'none'; form-action 'none'`.
   Agent `<script>` elements, inline handlers and `javascript:` URLs never run;
   the page fetches nothing from anywhere (no remote image, font, stylesheet,
   `@import`, fetch or WebSocket), so it can neither call dev-hub nor tell
   another site it was opened.
3. **One dev-hub script**, carrying the nonce `N` (16 random bytes, new for
   every render) and placed before the agent content, so markup can't wrap or
   capture it. It reports the document's height; turns every click (and
   middle click) on an `<a>` or `<area>`, SVG `xlink:href` included, into a
   message, so no link moves the frame; and says when its document is being
   left (`pagehide`). The parent opens absolute `http:`, `https:` and
   `mailto:` links in a new tab with `noopener,noreferrer`, never dev-hub's
   own address, and scrolls the pane to an in-page `#anchor`; it ignores
   relative links (they would resolve against dev-hub) and every other scheme.
4. **The parent trusts a message** only when its source is the frame's window,
   it carries the render's token (another 16 random bytes) and it has one of
   the known shapes; a height is clamped. The leaving note alone is taken on
   its token: it arrives after its window is gone, and it can only cause a
   redraw.
5. **No self-navigation.** CSP can't stop `<meta http-equiv="refresh">` from
   moving the frame. Before drawing, the view parses the agent's HTML inert
   (`DOMParser`) and drops every `meta[http-equiv]`, `<base>` and
   `<noscript>`. noscript has to go because DOMParser parses with scripting
   off and the frame with it on: the two read its content differently, so a
   meta hidden in it as text would come alive in the frame (found in review).
   As a last line, the view puts the page back with fresh randoms the moment
   the page says it is being left, and on any load it didn't start, says so,
   and after three tries stops drawing that version of the page. It doesn't
   wait for the other document's `load`, which that document controls (a
   request that never answers holds it off; found in review).
6. **The server is the backstop.** Even a document that escaped the CSP (one
   the frame navigated to) has the Origin `null`, which `isLocalRequest` in
   `core/server.ts` refuses for verbs and the event socket; a test pins it.

7. **Files stored with the page, from one route** (amended 2026-12-18, T-98;
   `docs/specs/files.md`, `docs/specs/pages.md` 7). A page that has stored
   files gets `img-src data: http://localhost:<port>/api/files/` and
   `media-src http://localhost:<port>/api/files/`. Every other directive,
   and every page without files, stays as above. Its scripts stay the nonce
   alone, and connect, frame, object and the rest stay `'none'`. The view
   rewrites `src` and `poster` = `files/<name>` on `img`, `video`, `audio`
   and `source` to that address, in the same inert parse that drops the
   navigation tags; a name the page has no file of becomes a warning in
   place. It keeps `autoplay` only on a `muted` player, gives every other
   player `controls`, and keeps declarative shadow roots inert (their
   `shadowrootmode` goes), so no markup hides from these rules. Over https
   there are no files (they would be mixed content).
   - **Why `localhost` and not the app's origin:** a CSP source with an
     IP-address host may not match (the app may be open on 127.0.0.1 or
     [::1]), and `'self'` means nothing in an opaque origin. The server
     takes the Host `localhost` either way.
   - **The route** (`GET /api/files/:id`) serves only an image or video
     whose type is read from its bytes and whose feature is running, by a
     random id. It sends `nosniff` and a `sandbox` CSP of its own, and it
     never redirects, because a CSP checks paths only until a redirect.
   - **No pairing:** the frame can't send the pairing header, and its loads
     are cross-site. The id is the capability. A local page that doesn't
     know it learns only a 404, and the bytes are what a read verb gives any
     local caller today. A page that has files can show any stored image or
     video whose id it knows, not only its own; ids come only from scoped
     verbs. A page still can't call dev-hub: `/api/files/` answers GETs of
     media and nothing else.
   - Tests pin the policy (`template.test.ts`), the rewriting and autoplay
     (`ui/navigation.test.ts`, `ui/PageFrame.test.tsx`), and the route's
     types, headers and 404s (`core/tests/server.test.ts`).

The HTML is stored as written. There is no sanitiser beyond dropping the
navigation tags above: the frame is the boundary, and a sanitiser that dev-hub
relied on in its own origin would be worse than any page.

**Checked live** (2026-12-03, Chrome, `scripts/pages-isolation.ts` on the
demo's probe page, 18 checks, three runs): no inline or remote script,
`onerror` or `javascript:` URL ran; the frame's origin was `null` and it could
read neither the app's document nor its storage; `fetch` to a verb and the
event socket were refused; remote images, CSS `url()`, `@import`, iframe and
object were refused by the CSP; neither the meta refresh nor the one hidden in
`<noscript>` moved the frame; `target="_top"`, `target="_self"`, SVG
`xlink:href` and `<area>` links moved neither the app nor the frame and opened
new tabs, and a relative link opened nothing; the form didn't submit; no
request left for another site; and a frame forced onto another site's
document whose load never ends was put back within the check's 1.5 s.

## Why not the alternatives

- **Sanitised HTML in dev-hub's own DOM** (DOMPurify, a shadow root): a
  sanitiser miss runs agent code with the person's full power.
- **Page scripts or vetted chart libraries**: scripts in the frame could still
  move it, read what the person types, and phish inside dev-hub's chrome. The
  value (interactive charts, mermaid) is not yet missed; inline SVG and CSS
  bars cover static charts and diagrams.
- **A second origin served by dev-hub** (a port or host for pages): features
  can't add routes, and it adds a listener without adding safety over an
  opaque origin plus CSP.

## Consequences

- Pages are static documents: no page scripts, no forms, no answers on the
  page. The person answers in chat or on the ticket's thread.
- A page that still finds a way to navigate (one the stripping and the click
  handler miss) shows another document for a moment, until its leaving note
  makes the view put it back. That document runs as an ordinary web page with an opaque origin and no
  access to dev-hub, and its loading is the one request that can tell another
  site a page was opened.
- Other agents read a page's text through `pages.get`; like a ticket's
  description, it can carry a prompt injection.
- A page can look like dev-hub's own buttons. The view's line above it says an
  agent wrote it, and nothing in a page can act in dev-hub.
- To allow page scripts later, revisit this ADR: the nonce and the guard stay,
  but the threat of reading the person's input on the page comes back.
