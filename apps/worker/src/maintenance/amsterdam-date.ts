const AMSTERDAM_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Amsterdam',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The date in Europe/Amsterdam as YYYY-MM-DD: the operating calendar, not UTC. */
export function amsterdamDate(now: Date): string {
  return AMSTERDAM_DAY.format(now);
}
