import { amsterdamDate } from './amsterdam-date';

describe('amsterdamDate', () => {
  // The partition month follows the operating calendar (Europe/Amsterdam), not UTC.
  it.each([
    ['2026-12-31T23:30:00Z', '2027-01-01'],
    ['2026-12-14T22:59:00Z', '2026-12-14'],
    ['2026-12-14T23:00:00Z', '2026-12-15'],
    // The switch to winter time: 22:30 UTC on 24 October is still CEST (UTC+2), so already the 25th.
    ['2026-10-24T22:30:00Z', '2026-10-25'],
    // The switch to summer time: 23:30 UTC on 27 March is still CET (UTC+1), so already the 28th.
    ['2027-03-27T23:30:00Z', '2027-03-28'],
    ['2027-03-27T22:30:00Z', '2027-03-27'],
  ])('%s is %s in Amsterdam', (instant, day) => {
    expect(amsterdamDate(new Date(instant))).toBe(day);
  });
});
