// How the dashboard writes numbers, times and changes, in the viewer's locale.

export const usd = (n: number) =>
  n >= 100 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;

export function hours(h: number): string {
  if (h <= 0) return "0 h";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  return h < 10 ? `${h.toFixed(1)} h` : `${Math.round(h)} h`;
}

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export const clock = (t: number) => time.format(t);
export const fullTime = (t: number) => full.format(t);

/** A moment short: the time today, the weekday this week, else the date; with the time. */
export function when(t: number, now: number): string {
  const sameDay = new Date(t).toDateString() === new Date(now).toDateString();
  if (sameDay) return time.format(t);
  if (now - t < 6 * 86_400_000) return `${day.format(t)} ${time.format(t)}`;
  return `${date.format(t)} ${time.format(t)}`;
}

/** An axis label for a bucket start: the hour for hourly buckets, else the weekday or date. */
export function tick(t: number, hourly: boolean, days: number): string {
  if (hourly) return time.format(t);
  return days <= 7 ? day.format(t) : date.format(t);
}

export const shortDate = (t: number) => date.format(t);

/** "up 12% from $36.80", "down from 7", "same as before"; null when there's nothing to compare. */
export function change(
  now: number,
  before: number | null,
  write: (n: number) => string,
): string | null {
  if (before === null) return null;
  if (before === 0 && now === 0) return "same as before";
  if (before === 0) return "none the period before";
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return `same as before`;
  return `${pct > 0 ? "up" : "down"} ${Math.abs(pct)}% from ${write(before)}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "in 3 h", "in 12 min", "tomorrow 02:00". */
export function until(t: number, now: number): string {
  const mins = Math.round((t - now) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `in ${mins} min`;
  if (mins < 12 * 60) return `in ${Math.round(mins / 60)} h`;
  return when(t, now);
}
