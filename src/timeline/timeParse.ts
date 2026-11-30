/**
 * Home-timezone date/time formatting and plain-English time-range parsing.
 *
 * All wall-clock computations use `Intl.DateTimeFormat` with the home's IANA
 * time zone (`HomeDoc.timezone`) so results are accurate across zones and DST
 * boundaries (spec §9.3, §13, CONTRACT §3 & §7.1).
 */

export interface HomeDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  weekday: string; // e.g. "Sun"
  monthShort: string; // e.g. "Nov"
}

export interface ParsedTimeRange {
  from: number;
  to: number;
  label: string;
  defaulted: boolean;
}

const HOUR_MS = 3_600_000;

function safeTimeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

/**
 * Extracts wall-clock date and time components for `epochMs` in IANA `tz`.
 */
export function getHomeDateParts(epochMs: number, tz: string): HomeDateParts {
  const zone = safeTimeZone(tz);
  const dtf = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const monthShortDtf = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    month: 'short',
  });

  const date = new Date(epochMs);
  const parts = dtf.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const rawHour = Number(lookup('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;

  return {
    year: Number(lookup('year')),
    month: Number(lookup('month')),
    day: Number(lookup('day')),
    hour,
    minute: Number(lookup('minute')),
    second: Number(lookup('second')),
    weekday: lookup('weekday'),
    monthShort: monthShortDtf.format(date),
  };
}

/**
 * Converts a wall-clock date/time in IANA `tz` to exact UTC epoch ms.
 * Iterative offset refinement handles DST transitions cleanly.
 */
export function homeWallClockToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tz: string,
  ms = 0,
): number {
  const zone = safeTimeZone(tz);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  let guess = targetUtc;

  for (let i = 0; i < 3; i++) {
    const p = getHomeDateParts(guess, zone);
    const representedUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, ms);
    const offset = representedUtc - guess;
    const next = targetUtc - offset;
    if (next === guess) break;
    guess = next;
  }

  return guess;
}

/**
 * Shifts a calendar date (year, month, day) by `deltaDays` without losing accuracy on 23h/25h DST days.
 */
export function shiftCalendarDate(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

/**
 * Formats an epoch ms timestamp as 24-hour `HH:MM` in `tz`.
 */
export function formatHomeTime(epochMs: number, tz: string): string {
  const p = getHomeDateParts(epochMs, tz);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Formats an epoch ms timestamp as a short heading like `"Sun 29 Nov"` in `tz`.
 */
export function formatHomeDateHeading(epochMs: number, tz: string): string {
  const p = getHomeDateParts(epochMs, tz);
  return `${p.weekday} ${p.day} ${p.monthShort}`;
}

/**
 * Formats an epoch ms timestamp as `yyyymmddHH` rollup key in `tz`.
 */
export function formatRollupKey(epochMs: number, tz: string): string {
  const p = getHomeDateParts(epochMs, tz);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}${pad2(p.hour)}`;
}

/**
 * Parses a natural-language time phrase inside a caregiver question into an
 * epoch-ms `[from, to]` range in the home's IANA time zone.
 *
 * Supported phrases (§9.3):
 *  - "last hour" / "past hour" -> now - 1h .. now
 *  - "last night" -> prev day 22:00 .. today 07:00
 *  - "yesterday" (and "yesterday morning/afternoon/evening")
 *  - "at 3pm" / "around 14:30" -> ±1 hour around that wall-clock time today
 *  - "this morning" / "morning" -> 06:00 .. 12:00
 *  - "this afternoon" / "afternoon" -> 12:00 .. 17:00
 *  - "this evening" / "evening" -> 17:00 .. 22:00
 *  - "today" -> 00:00 .. 23:59:59.999
 *  - default (none matched) -> today with `defaulted: true`
 */
export function parseTimeRange(
  question: string,
  nowEpochMs: number,
  tz: string,
): ParsedTimeRange {
  const zone = safeTimeZone(tz);
  const nowParts = getHomeDateParts(nowEpochMs, zone);
  const { year, month, day } = nowParts;
  const prev = shiftCalendarDate(year, month, day, -1);
  const q = question.toLowerCase();

  const atToday = (h: number, m: number, s = 0, ms = 0) =>
    homeWallClockToEpochMs(year, month, day, h, m, s, zone, ms);
  const atPrev = (h: number, m: number, s = 0, ms = 0) =>
    homeWallClockToEpochMs(prev.year, prev.month, prev.day, h, m, s, zone, ms);

  // 1. "last hour" / "past hour"
  if (/\b(?:last|past)\s+(?:1\s+)?hour\b/.test(q)) {
    return {
      from: nowEpochMs - HOUR_MS,
      to: nowEpochMs,
      label: 'last hour',
      defaulted: false,
    };
  }

  // 2. "last night" / "overnight"
  if (/\b(?:last\s+night|overnight)\b/.test(q)) {
    return {
      from: atPrev(22, 0, 0, 0),
      to: atToday(7, 0, 0, 0),
      label: 'last night',
      defaulted: false,
    };
  }

  // 3. "yesterday" (optionally qualified with morning / afternoon / evening)
  if (/\byesterday\b/.test(q)) {
    if (/\bmorning\b/.test(q)) {
      return {
        from: atPrev(6, 0, 0, 0),
        to: atPrev(12, 0, 0, 0),
        label: 'yesterday morning',
        defaulted: false,
      };
    }
    if (/\bafternoon\b/.test(q)) {
      return {
        from: atPrev(12, 0, 0, 0),
        to: atPrev(17, 0, 0, 0),
        label: 'yesterday afternoon',
        defaulted: false,
      };
    }
    if (/\bevening\b/.test(q)) {
      return {
        from: atPrev(17, 0, 0, 0),
        to: atPrev(22, 0, 0, 0),
        label: 'yesterday evening',
        defaulted: false,
      };
    }
    return {
      from: atPrev(0, 0, 0, 0),
      to: atPrev(23, 59, 59, 999),
      label: 'yesterday',
      defaulted: false,
    };
  }

  // 4. Explicit clock time: "at 3pm", "around 3:30 pm", "around 14:30", "at 09:15"
  const ampmMatch = q.match(
    /(?:\b(?:at|around|about|near)\s+)?\b(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i,
  );
  if (ampmMatch) {
    let hour = Number(ampmMatch[1]);
    const minute = ampmMatch[2] ? Number(ampmMatch[2]) : 0;
    const period = ampmMatch[3]!.replace(/\./g, '').toLowerCase();
    if (period === 'pm' && hour < 12) hour += 12;
    if (period === 'am' && hour === 12) hour = 0;
    const center = atToday(hour, minute, 0, 0);
    return {
      from: center - HOUR_MS,
      to: center + HOUR_MS,
      label: `around ${pad2(hour)}:${pad2(minute)}`,
      defaulted: false,
    };
  }

  const h24Match = q.match(
    /(?:\b(?:at|around|about|near)\s+)?\b([01]?\d|2[0-3]):([0-5]\d)\b/,
  );
  if (h24Match) {
    const hour = Number(h24Match[1]);
    const minute = Number(h24Match[2]);
    const center = atToday(hour, minute, 0, 0);
    return {
      from: center - HOUR_MS,
      to: center + HOUR_MS,
      label: `around ${pad2(hour)}:${pad2(minute)}`,
      defaulted: false,
    };
  }

  // 5. "this morning" / "morning"
  if (/\b(?:this\s+)?morning\b/.test(q)) {
    return {
      from: atToday(6, 0, 0, 0),
      to: atToday(12, 0, 0, 0),
      label: 'this morning',
      defaulted: false,
    };
  }

  // 6. "this afternoon" / "afternoon"
  if (/\b(?:this\s+)?afternoon\b/.test(q)) {
    return {
      from: atToday(12, 0, 0, 0),
      to: atToday(17, 0, 0, 0),
      label: 'this afternoon',
      defaulted: false,
    };
  }

  // 7. "this evening" / "evening"
  if (/\b(?:this\s+)?evening\b/.test(q)) {
    return {
      from: atToday(17, 0, 0, 0),
      to: atToday(22, 0, 0, 0),
      label: 'this evening',
      defaulted: false,
    };
  }

  // 8. "today"
  if (/\btoday\b/.test(q)) {
    return {
      from: atToday(0, 0, 0, 0),
      to: atToday(23, 59, 59, 999),
      label: 'today',
      defaulted: false,
    };
  }

  // 9. Default to today
  return {
    from: atToday(0, 0, 0, 0),
    to: atToday(23, 59, 59, 999),
    label: 'today',
    defaulted: true,
  };
}
