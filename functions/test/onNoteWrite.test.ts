import { describe, expect, it } from 'vitest';
import { buildHourlyRollupText } from '../src/onNoteWrite';

describe('buildHourlyRollupText', () => {
  it('preserves high-concern late-hour incidents within the 200-char limit', () => {
    const base = Date.UTC(2026, 10, 29, 10, 0, 0);
    const entries = Array.from({ length: 12 }, (_, i) => ({
      detectedAt: base + i * 3 * 60_000,
      activity: `entered zone_${i}`,
      zone: `living_area_${i}`,
      concern: 'none',
    }));
    entries.push({
      detectedAt: base + 55 * 60_000,
      activity: 'possible fall detected',
      zone: 'hallway',
      concern: 'high',
    });

    const text = buildHourlyRollupText(entries, 'UTC', 200);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text).toContain('10:55 possible fall detected (hallway)');
  });

  it('returns fallback copy when an hour has no entries', () => {
    expect(buildHourlyRollupText([], 'UTC')).toBe('No recorded activity.');
  });
});
