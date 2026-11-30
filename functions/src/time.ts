import type { TimestampLike } from './types';

export function timestampToMillis(ts: TimestampLike | null | undefined): number | null {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') {
    return ts.toMillis();
  }
  return ts.seconds * 1000 + Math.floor(ts.nanoseconds / 1_000_000);
}

export function isValidIanaTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (trimmed.length === 0 || trimmed.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats an epoch millisecond timestamp as 24-hour HH:MM in the home's IANA time zone.
 */
export function formatHomeTime(epochMs: number, timezone: string): string {
  const safeTz = isValidIanaTimeZone(timezone) ? timezone : 'UTC';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString().slice(11, 16);
  }
}

/**
 * Formats an epoch millisecond timestamp as yyyy-mm-dd in the home's IANA time zone.
 */
export function formatHomeDateKey(epochMs: number, timezone: string): string {
  const safeTz = isValidIanaTimeZone(timezone) ? timezone : 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(epochMs));
    const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const month = parts.find((p) => p.type === 'month')?.value ?? '01';
    const day = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${year}-${month}-${day}`;
  } catch {
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

export function formatOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
