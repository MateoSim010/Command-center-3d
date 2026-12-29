const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/**
 * "3 minutes ago", "yesterday", "now" (in the given locale). Pass `numeric: 'always'` where the
 * text follows a word such as "next", so it reads "in 1 week" rather than "next week".
 */
export function relativeTime(
  iso: string,
  now: Date = new Date(),
  locale?: string,
  numeric: Intl.RelativeTimeFormatNumeric = 'auto',
): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric });
  const seconds = Math.round((new Date(iso).getTime() - now.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return rtf.format(0, 'second');
}

/** "$1.23"; small amounts keep enough precision to be non-zero ("$0.0004"). */
export function formatUsd(amount: number): string {
  if (amount === 0) return '$0.00';
  if (Math.abs(amount) < 0.0001) return '<$0.0001';
  if (Math.abs(amount) < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

/** This browser's time zone, sent with a time so "07:30" means the owner's own morning. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
