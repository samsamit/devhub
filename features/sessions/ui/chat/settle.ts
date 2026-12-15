// Runs a card's answer callback and reports a failure (a thrown error or a
// rejected promise) as a message, so the card can re-enable itself.

export function settle(run: () => Promise<unknown> | void, onFail: (message: string) => void) {
  const fail = (error: unknown) => onFail(error instanceof Error ? error.message : String(error));
  try {
    Promise.resolve(run()).catch(fail);
  } catch (error) {
    fail(error);
  }
}
