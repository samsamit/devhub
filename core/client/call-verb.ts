// The browser's one way to act (P4): call a verb over HTTP, as the person
// when this browser is paired (ADR 0006).

import { personHeaders, personSession, wasPaired } from "./person.ts";

export class VerbError extends Error {
  readonly verb: string;
  readonly status: number;
  constructor(verb: string, status: number, message: string) {
    super(message);
    this.name = "VerbError";
    this.verb = verb;
    this.status = status;
  }
}

/** An error as a sentence: verbs write their refusals in lower case, without a full stop. */
export const errorText = (error: unknown) => {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

/**
 * Runs verb `name` with `input` and returns its output. Throws `VerbError`
 * with the server's message when the input is invalid or the verb fails.
 */
export async function callVerb<O = unknown>(
  name: string,
  input: unknown = {},
  fetchImpl: typeof fetch = fetch,
): Promise<O> {
  const send = (token: string | null) =>
    fetchImpl(`/api/verbs/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...personHeaders(token) },
      body: JSON.stringify(input),
    });
  // A paired tab whose session can't be opened again (its key unpaired) sends nothing:
  // without its token the call would run as an agent's, not the person's (ADR 0006).
  const asPerson = async (fresh: boolean) => {
    const token = await personSession({ fresh, fetchImpl });
    if (token === null && wasPaired()) {
      throw new VerbError(name, 401, "this browser isn't paired with dev-hub any more");
    }
    return send(token);
  };
  let res: Response;
  try {
    res = await asPerson(false);
    // The server forgot this tab's session (it restarted): open a new one and try once more.
    if (res.status === 401) res = await asPerson(true);
  } catch (error) {
    if (error instanceof VerbError) throw error;
    throw new VerbError(name, 503, "Can't reach the dev-hub server. Is it running?");
  }
  let body: { ok: true; output: O } | { ok: false; error: string };
  try {
    body = await res.json();
  } catch {
    throw new VerbError(
      name,
      res.status,
      res.status >= 502 && res.status <= 504
        ? "Can't reach the dev-hub server. Is it running?"
        : `verb "${name}" answered ${res.status} without JSON`,
    );
  }
  if (!body.ok) throw new VerbError(name, res.status, body.error);
  return body.output;
}
