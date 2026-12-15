// Time as a timer-driven feature sees it (schedules, pulls, connectors, triggers):
// tests pass one they move by hand.

export type Clock = {
  /** Now, in epoch milliseconds. */
  now: () => number;
  /** Runs `run` once after `ms`; returns what `clearTimer` takes. */
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return timer;
  },
  clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
};
