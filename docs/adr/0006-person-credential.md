---
status: accepted by the lead for T-22, 2026-12-03, for the owner to review
---

# A call is the person's only when a paired browser's key opened its session

Until now core treated every HTTP and WebSocket call without
`x-devhub-caller: agent` as the person's. Every session has a shell, so any
session could call any person-only verb (hiring, settings, feature switches,
answering its own permission prompts) with `curl`. This reverses the
default. Core decides "person" only from a session that a paired browser
opened by signing with a key sessions never hold; every other call is an
agent call. It is hard to reverse because every "only the person can" rule
builds on it, and because the person's own CLI loses person-level calls.

Spec: `docs/specs/person-credential.md`.

## Decision

- **Pairing.** A one-time, 10-minute code goes only to the terminal of the
  server that issued it, as a link (`/#pair=<code>`). It never appears in a
  response, a file, the environment or a log. The page swaps the code once
  to register an ECDSA P-256 public key. The private key is non-extractable
  and lives in the origin's IndexedDB.
- **Storage.** The server keeps public keys only, in
  `DEV_HUB_HOME/paired-browsers.json`, so pairing survives restarts.
- **Sessions.** Each tab signs a one-time challenge for a session token that
  lives only in the server process's memory. Challenges are stateless (an
  expiry and a MAC under a key in that memory), so they can't be flooded out. The token goes as the
  `x-devhub-person` header on verb calls and as a WebSocket subprotocol.
- **Defaults.** A call with no token is an agent's. A call with an unknown
  token gets a 401: the page opens a new session. The CLI and `devhub mcp`
  are agent-level for everyone.
- **Both loopbacks.** The server listens on 127.0.0.1 and [::1], and refuses
  to start when [::1] is taken. Otherwise a process on [::1] would answer
  `localhost` in front of it.

## Alternatives rejected

- **A bearer token in an `HttpOnly`, `SameSite=Strict` cookie** (what the
  ticket first named). Cookies are scoped to a host, not a port, so a
  browser sends `localhost:5280`'s cookies to `localhost:<any port>`. A
  session can listen on a port and `open http://localhost:9999`. That
  top-level navigation counts as same-site, so even a Strict cookie arrives.
- **A bearer token in `localStorage`** (this ADR's first draft). Storage
  scoped to the origin keeps other ports out. But the token goes to
  whatever answers on dev-hub's own port, and that can be a process that
  grabbed the port while dev-hub restarted, or 5274 between saves in
  development. A long-lived token caught there works on the next start.
  With a key and sessions, all such a listener gets is a token the next
  process doesn't know and signatures of challenges no server issued.
- **A shared secret for challenge and response.** The server would have to
  keep the secret, or something equal to it, on disk where sessions can
  read it. Public keys can lie there safely.
- **A new secret on every start, kept only in memory** (no pairing file).
  The person would pair after every restart. A session able to write the
  pairing file can edit dev-hub's source as well, which takes effect at the
  same next start, so the file opens no new way in.
- **A secret on disk or in the keychain for the CLI.** Anything the person's
  CLI could read, a session running as the same user could read too
  (`security find-generic-password` included).
- **Auto-opening the link on start.** `open <url>` puts the code in the
  process list, readable by a session polling `ps`. One click on the printed
  link costs little, and only on a new browser.

## Limits

Same OS user means anything on disk or in another process is reachable in
principle:

- A process holding dev-hub's port while dev-hub is down is dev-hub's origin
  to the browser. If the person loads a page from it then, its script can
  use the browser's key.
- The browser profile holds the key material.
- A session can run dev-hub itself on the person's data and pair itself, or
  edit dev-hub's files and code. Either takes effect at the next start: the
  daily server reads its UI once, at start, for this reason. In development,
  Vite serves web/'s source as it changes, at once.
- The terminal's scrollback, read through a multiplexer, shows a live code.
- Process memory is open where the OS allows debugging.

The plain paths are closed: the API, CLI and MCP, reading dev-hub's files,
and listening on its port. What is left needs a deliberate attack on another
program. The spec lists each case.
