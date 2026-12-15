# Security

## Reporting a vulnerability

Please report security problems privately, through GitHub's private
vulnerability reporting: open the repository's **Security** tab and choose
**Report a vulnerability**. Don't open a public issue or pull request for a
security problem.

Include what you found, how to reproduce it, and what an attacker could do
with it. You'll get an answer as soon as the maintainer can look at it.

## Scope

dev-hub runs on your own machine. Its server listens on `127.0.0.1` and `::1`
only, and it drives your own signed-in `claude`. Reports that matter most:

- a way for a web page, another local user or an agent session to call verbs
  that only the person may call (see `docs/adr/0006-person-credential.md`);
- a way for an agent to widen its own tools or permission mode;
- a secret the person gave dev-hub leaking into outputs, events, logs or
  errors (see `docs/adr/0001-secrets.md`).
