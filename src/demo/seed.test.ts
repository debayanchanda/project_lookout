import { describe, expect, it, vi } from 'vitest';
import type { AlertDoc, NoteDoc } from '@contract/types';

vi.mock('@/data/auth', () => ({
  LOCAL_DEMO_UID: 'local-demo-visitor',
  signInDemo: vi.fn(async () => 'local-demo-visitor'),
}));

import { signInDemo } from '@/data/auth';
import { createMemoryRepos, type WithId } from '@/data/repos';
import { formatHomeTime } from '@/timeline/timeParse';
import {
  DEMO_SESSION_KEY,
  createDemoSeedData,
  ensureDemoHome,
  seedDemoHome,
} from './seed';

describe('demo/seed', () => {
  it('createDemoSeedData generates 5 zones, built-in + custom rule, >= 42 notes, rollups, and 3 alert statuses', () => {
    const data = createDemoSeedData({
      ownerUid: 'visitor-1',
      tz: 'Asia/Kolkata',
      simulatedDay: '2026-11-29',
    });

    // Home & demo flag
    expect(data.home.demo).toBe(true);
    expect(data.home.timezone).toBe('Asia/Kolkata');

    // 5 zones including hallway exit
    expect(data.zones.map((z) => z.name)).toEqual([
      'kitchen',
      'sofa',
      'bed',
      'doorway',
      'hallway',
    ]);
    expect(data.zones.find((z) => z.name === 'hallway')?.type).toBe('exit');

    // Built-in rules + 1 custom doorway overnight rule
    expect(data.rules.length).toBe(6);
    const custom = data.rules.find((r) => !r.builtIn);
    expect(custom?.text).toContain('doorway');
    expect(custom?.compiled.clauses[0]?.schedule.start_hhmm).toBe('22:00');
    expect(custom?.compiled.clauses[0]?.schedule.end_hhmm).toBe('06:00');

    // >= 42 notes spanning 07:10 - 19:30 with required moments
    expect(data.notes.length).toBeGreaterThanOrEqual(42);
    expect(formatHomeTime(data.notes[0]!.detectedAt, 'Asia/Kolkata')).toBe('07:10');
    expect(
      formatHomeTime(data.notes[data.notes.length - 1]!.untilAt, 'Asia/Kolkata'),
    ).toBe('19:30');

    const lunch = data.notes.find((n) => n.activity === 'eating at the table');
    expect(lunch).toBeDefined();
    expect(lunch!.zone).toBe('kitchen');
    expect(formatHomeTime(lunch!.detectedAt, 'Asia/Kolkata')).toBe('12:35');
    expect(formatHomeTime(lunch!.untilAt, 'Asia/Kolkata')).toBe('12:58');

    const nap = data.notes.find((n) => n.activity === 'taking a nap');
    expect(nap).toBeDefined();
    expect(nap!.zone).toBe('sofa');
    expect(formatHomeTime(nap!.detectedAt, 'Asia/Kolkata')).toBe('14:10');
    expect(formatHomeTime(nap!.untilAt, 'Asia/Kolkata')).toBe('15:00');

    const noOne = data.notes.find((n) => n.activity === 'No one in view');
    expect(noOne).toBeDefined();
    expect(formatHomeTime(noOne!.detectedAt, 'Asia/Kolkata')).toBe('16:20');
    expect(formatHomeTime(noOne!.untilAt, 'Asia/Kolkata')).toBe('16:55');

    // All notes marked simulated and within contract limits
    for (const note of data.notes) {
      expect(note.simulated).toBe(true);
      expect(note.untilAt).toBeGreaterThanOrEqual(note.detectedAt);
      expect(note.activity.split(/\s+/).length).toBeLessThanOrEqual(6);
      expect(note.summary.split(/\s+/).length).toBeLessThanOrEqual(20);
    }

    // Hourly rollups with yyyymmddHH keys
    expect(data.rollups.length).toBeGreaterThanOrEqual(12);
    expect(data.rollups[0]!.key).toBe('2026112907');
    for (const r of data.rollups) {
      expect(r.doc.text.length).toBeLessThanOrEqual(200);
    }

    // 3 alerts covering open, acknowledged (Priya / real), auto_resolved ("Got up at 11:18")
    expect(data.alerts).toHaveLength(3);
    expect(data.alerts.map((a) => a.doc.status)).toEqual([
      'open',
      'acknowledged',
      'auto_resolved',
    ]);
    const acked = data.alerts.find((a) => a.doc.status === 'acknowledged')!;
    expect(acked.doc.ackByName).toBe('Priya');
    expect(acked.doc.ackOutcome).toBe('real');

    const autoRes = data.alerts.find((a) => a.doc.status === 'auto_resolved')!;
    expect(autoRes.doc.resolvedReason).toBe('Got up at 11:18');
  });

  it('seedDemoHome writes all seed documents cleanly through repos', async () => {
    const repos = createMemoryRepos();
    const { homeId } = await repos.homes.createDemo({ timezone: 'Asia/Kolkata' });

    await seedDemoHome(repos, homeId, {
      ownerUid: 'owner-1',
      tz: 'Asia/Kolkata',
      simulatedDay: '2026-11-29',
    });

    const home = await repos.homes.get(homeId);
    expect(home?.zones).toHaveLength(5);

    let notes: WithId<NoteDoc>[] = [];
    const unsubNotes = repos.notes.watchRange(homeId, 0, Number.MAX_SAFE_INTEGER, (list) => {
      notes = list;
    });
    unsubNotes();
    expect(notes.length).toBeGreaterThanOrEqual(42);

    const rollups = await repos.rollups.list(homeId);
    expect(rollups.length).toBeGreaterThanOrEqual(12);

    let alerts: WithId<AlertDoc>[] = [];
    const unsubAlerts = repos.alerts.watch(homeId, (list) => {
      alerts = list;
    });
    unsubAlerts();
    expect(alerts).toHaveLength(3);
    expect(alerts.map((a) => a.status).sort()).toEqual([
      'acknowledged',
      'auto_resolved',
      'open',
    ]);
  });

  it('ensureDemoHome falls back cleanly to in-memory repos when offline/unconfigured and caches in sessionStorage', async () => {
    sessionStorage.removeItem(DEMO_SESSION_KEY);
    vi.mocked(signInDemo).mockResolvedValueOnce('local-demo-visitor');
    const dummyRepos = createMemoryRepos();

    const result = await ensureDemoHome(dummyRepos, {
      tz: 'Asia/Kolkata',
      simulatedDay: '2026-11-29',
    });

    expect(result.offlineFallback).toBe(true);
    expect(result.uid).toBe('local-demo-visitor');
    expect(sessionStorage.getItem(DEMO_SESSION_KEY)).toBe(result.homeId);

    const home = await result.repos.homes.get(result.homeId);
    expect(home?.demo).toBe(true);
    expect(home?.zones).toHaveLength(0);
  });

  it('ensureDemoHome falls back cleanly if createDemo throws while signed in', async () => {
    sessionStorage.removeItem(DEMO_SESSION_KEY);
    vi.mocked(signInDemo).mockResolvedValueOnce('anon-uid-123');
    const failingRepos = createMemoryRepos();
    vi.spyOn(failingRepos.homes, 'createDemo').mockRejectedValueOnce(new Error('offline'));

    const result = await ensureDemoHome(failingRepos, {
      tz: 'Asia/Kolkata',
      simulatedDay: '2026-11-29',
    });

    expect(result.offlineFallback).toBe(true);
    expect(result.uid).toBe('anon-uid-123');
    expect((await result.repos.homes.get(result.homeId))?.demo).toBe(true);
  });
});
