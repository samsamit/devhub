# The person's credential: a paired browser (T-22)

Decision record: ADR 0006. Before this, core took any HTTP or WebSocket call
without an agent marker for the person's, so a session's `curl
localhost:5280/api/verbs/hub.setFeature` ran as the person. Now a call is the
person's only when it carries a session that a paired browser opened with its
own key. Everything else is an agent call (`ctx.caller: "agent"`).

## How a browser pairs

1. The server keeps at most one **pairing code** (256 random bits) in
   memory, never on disk. It lives 10 minutes and is spent on first use.
2. The code travels only as a link the server prints to **its own terminal**:
   `http://localhost:5280/#pair=<code>`. It is printed at start-up when no
   browser is paired yet, and when an unpaired browser asks (the pairing
   screen's button, `POST /api/pair/link`). Asking prints the link and never
   answers with the code. Asking again while a code lives prints the same
   code, at most every 5 seconds and 3 times in all, so asking can't flood
   the terminal or replace the link the person is about to click.
   `node app/server.ts` writes the link to a terminal only: to stdout when
   that is one, else to `/dev/tty`, else nowhere. A pipe or log never gets
   it. Only the scratch tools (`pnpm demo`, stress) print to stdout, for the
   agent that started them.
3. The person clicks the link (one click; the terminal opens it). The page
   reads the code from the fragment, which is never sent in a request line or
   a `Referer`. It makes an **ECDSA P-256 key pair** whose private key is
   non-extractable, kept in this origin's IndexedDB, and registers the
   public key with the code (`POST /api/pair`). Then it strips the fragment.
   A second use of the code is refused, and the terminal prints a line for
   every pairing ("Chrome paired at 14:02. Not you? …"), so a stolen code
   shows: the person's own click then fails.
4. The server keeps only public keys, in memory and in
   `DEV_HUB_HOME/paired-browsers.json` (0600, written atomically), so a
   browser stays paired across restarts. Reading or copying the file gives
   nothing to sign with. Unpair every browser by deleting the file and
   restarting.

## How a call proves it

- **A session per tab and per server process.** The page asks for a
  challenge (`POST /api/pair/challenge`, 60 seconds) and signs
  `"dev-hub session " + challenge` with its key. `POST /api/pair/session`
  checks the signature against the paired public key and answers with a
  random **session token**, kept only in that server process's memory.
- The server stores no challenge. Each one carries its expiry and the
  process's MAC of it, so asking for any number can't push out the one a
  browser is signing. A challenge used once is remembered until it expires.
  A stale, used or other process's challenge gets 409, and the page signs a
  new one, once. A key the server doesn't know gets 403: the browser isn't
  paired.
- HTTP: every verb call sends `x-devhub-person: <session token>`. A known
  token runs the verb as the person. No header runs it as an agent. An
  unknown token gets a 401, and the page opens a new session and tries once
  more: the server restarted and forgot it.
- WebSocket (`/api/events`): the page offers the subprotocols
  `["devhub", <session token>]`, since a browser can't set headers on a
  socket. The server refuses the upgrade without a known token. A socket
  that was refused opens a new session before it tries again.
- A browser whose key the server doesn't know (the file deleted) gets 403 on
  its session and shows the pairing screen, open tabs included. A tab that
  had a session never sends a call without one: the call fails, since it
  would otherwise run as an agent's. An unpaired browser sees the pairing
  screen and nothing else.
- Pairing keeps the new key before spending the code, so a browser that
  can't keep one doesn't use up the link, and a spent link leaves a key paired
  earlier in place.
- The daily server reads the built UI (web/dist) once, at start. Every script
  served at dev-hub's origin can use the key, so a file a session drops into
  web/dist, or an asset it rewrites, isn't served before the next start. The
  scratch tools read it per request, so a rebuild shows on reload.
- The old `x-devhub-caller: agent` header goes: no marker is needed when the
  default is "agent".

## The CLI

The `devhub` CLI can't hold a key that a session couldn't use as well, so
every CLI call (and `devhub mcp`) is agent-level: person-only verbs
(`agents: false`, approve, secret inputs) are refused there and done in the
UI. Its usage and each such verb's help say so.

## Browser and network safety

Every HTTP and WebSocket request needs a loopback `Host` (against DNS
rebinding) and, when it sends one, an `Origin` equal to that host (against
other sites and other local apps). The server listens on **both** 127.0.0.1
and [::1] at its port. A browser may reach `localhost` over either, and
whatever answers gets its calls, so dev-hub holds both. It refuses to start
when [::1] is already taken, and runs on 127.0.0.1 alone only where the
machine has no IPv6 loopback.

## What it protects against, and what it doesn't

A session runs as the same OS user as dev-hub and as the browser. This
closes the **plain paths**:

- Calling dev-hub's API, CLI or MCP tools with any header or input gets
  agent-level answers.
- Reading dev-hub's files gives no credential.
- Listening on dev-hub's port while it restarts, or in development, where
  `node --watch` frees 5274 on every save while Vite keeps proxying, gets
  only session tokens the next process doesn't know and signatures of
  challenges no server issued.

Getting past it takes a deliberate attack on another program, which nothing
in a session's normal work does. These remain possible in principle:

- **Serving a page as dev-hub.** A process that holds dev-hub's port while
  it is down *is* dev-hub's origin to the browser. If the person loads a
  page from it then (a reload, a new tab), its script runs with the
  browser's key and can open sessions with the real server once it is back.
  The same holds for a service worker it registers then.
- **The browser's own storage.** The key lies in the browser profile's
  IndexedDB. A session that reads the profile can take the key material.
- **Development mode.** `pnpm dev`'s Vite serves web/'s source at the
  development origin as it changes, so a session that edits web/ runs its
  script there at once, with that browser's key for the development
  instance. Pair the development instance only in a browser profile you
  don't use for the daily one; each origin has its own key anyway.
- **Running dev-hub on the person's data.** A session can start its own
  `node app/server.ts` on `~/.dev-hub` inside a terminal it owns (`script`,
  a pty) and pair itself. The key it adds to `paired-browsers.json` works
  on the person's instance after its next start. It can also edit
  dev-hub's source or that file directly; both take effect at the next
  start.
- **The terminal.** A session that can read the terminal dev-hub runs in
  (e.g. `tmux capture-pane` when dev-hub runs in tmux) can see a live code
  and race the person's click. The code then fails for the person, and the
  terminal shows the extra pairing.
- **Other processes' memory**, by debugging dev-hub or the browser as the
  same user, where the OS allows it.

## Agents' instances

Live checks and `pnpm demo` run their own instance on another port with a
scratch home. Its pairing link goes to that instance's stdout, which the
agent that started it reads, so the agent pairs its own scripted browser.
`pnpm shots <pairing link> …` and `scripts/pages-isolation.ts` pair a Chrome
profile of their own (under the temp folder, one per address), so later runs
against the same instance take the plain address.

## Tests

- Unpaired HTTP calls run as an agent: an `agents: false` verb, an approve
  verb and a secret-input verb are refused; a read and an agent-open write
  verb still run.
- A paired browser's session runs calls as the person; an unknown token is
  a 401.
- A pairing code works once, expires, is shown 3 times at most, and is never
  in a response.
- A session needs a paired key's signature of a live, one-time challenge of
  this process. A flood of challenges leaves a browser's own one good. A
  restart knows the key but none of the earlier sessions.
- The daily server serves the UI as it was at start.
- The event socket refuses an upgrade without a known session token.
- The server answers on [::1] too, and refuses to start when [::1] is taken.
- No token, code or signature appears in a session's environment, a verb's
  output, an event or a log line.
- The browser:
  - `#pair=` registers a non-extractable key and strips the fragment;
  - calls and the socket carry the session token;
  - a 401 opens a new session, and a 409 a new challenge, once;
  - a tab that had a session never sends a call without one;
  - a refused socket opens a new session before it tries again;
  - pairing doesn't spend the code when the key can't be kept;
  - an unpaired browser, or one the server forgot, gets only the pairing
    screen.
