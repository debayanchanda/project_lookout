import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/errors';
import {
  claimPairingCodeCore,
  createPairingCodeCore,
  PAIRING_CODE_TTL_MS,
  type ClaimPairingDeps,
  type ClaimTxStore,
  type CreatePairingDeps,
} from '../src/pairingLogic';
import type { MemberDoc, PairingCodeDoc } from '../src/types';

function makeTs(ms: number) {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
  };
}

describe('createPairingCodeCore', () => {
  const NOW = 1_764_400_000_000;

  function makeDeps(overrides: Partial<CreatePairingDeps> = {}): CreatePairingDeps {
    return {
      getMemberRole: vi.fn().mockResolvedValue('owner'),
      consumeCreateRateLimit: vi.fn().mockResolvedValue(true),
      generateCode: vi.fn().mockReturnValue('482910'),
      tryReserveCode: vi.fn().mockResolvedValue(true),
      now: () => NOW,
      ...overrides,
    };
  }

  it('creates a 6-digit caregiver pairing code with 15-minute expiry and QR payload', async () => {
    const deps = makeDeps();
    const res = await createPairingCodeCore(
      deps,
      { uid: 'owner-1', isAnonymous: false },
      { homeId: 'home_1', role: 'caregiver' },
    );

    expect(res).toEqual({
      code: '482910',
      expiresAt: NOW + PAIRING_CODE_TTL_MS,
      qr: 'fsm://pair?code=482910',
    });
    expect(deps.tryReserveCode).toHaveBeenCalledWith(
      '482910',
      {
        homeId: 'home_1',
        role: 'caregiver',
        createdBy: 'owner-1',
        expiresAtMs: NOW + PAIRING_CODE_TTL_MS,
      },
      NOW,
    );
  });

  it('rejects non-owners and invalid roles (including owner)', async () => {
    const caregiverDeps = makeDeps({
      getMemberRole: vi.fn().mockResolvedValue('caregiver'),
    });

    await expect(
      createPairingCodeCore(
        caregiverDeps,
        { uid: 'cg-1', isAnonymous: false },
        { homeId: 'home_1', role: 'hub' },
      ),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    const ownerDeps = makeDeps();
    await expect(
      createPairingCodeCore(
        ownerDeps,
        { uid: 'owner-1', isAnonymous: false },
        { homeId: 'home_1', role: 'owner' },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('enforces the 10 codes/hour rate limit', async () => {
    const deps = makeDeps({
      consumeCreateRateLimit: vi.fn().mockResolvedValue(false),
    });

    await expect(
      createPairingCodeCore(
        deps,
        { uid: 'owner-1', isAnonymous: false },
        { homeId: 'home_1', role: 'hub' },
      ),
    ).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('retries up to 5 times on code collision and succeeds when a slot is free', async () => {
    const codes = ['111111', '222222', '333333'];
    let idx = 0;
    const tryReserveCode = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const deps = makeDeps({
      generateCode: () => codes[idx++]!,
      tryReserveCode,
    });

    const res = await createPairingCodeCore(
      deps,
      { uid: 'owner-1', isAnonymous: false },
      { homeId: 'home_1', role: 'hub' },
    );

    expect(res.code).toBe('333333');
    expect(tryReserveCode).toHaveBeenCalledTimes(3);
  });

  it('aborts after 5 consecutive collisions', async () => {
    const deps = makeDeps({
      tryReserveCode: vi.fn().mockResolvedValue(false),
    });

    await expect(
      createPairingCodeCore(
        deps,
        { uid: 'owner-1', isAnonymous: false },
        { homeId: 'home_1', role: 'hub' },
      ),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(deps.tryReserveCode).toHaveBeenCalledTimes(5);
  });
});

describe('claimPairingCodeCore', () => {
  const NOW = 1_764_400_000_000;

  interface FakeState {
    codes: Map<string, PairingCodeDoc>;
    homes: Map<string, { name: string }>;
    members: Map<string, MemberDoc>;
    users: Map<string, { displayName: string; homes: string[] }>;
    failures: Map<string, number[]>;
  }

  function makeEnv(initialCode?: [string, PairingCodeDoc]) {
    const state: FakeState = {
      codes: new Map(initialCode ? [initialCode] : []),
      homes: new Map([['home_1', { name: "Mum's flat" }]]),
      members: new Map(),
      users: new Map(),
      failures: new Map(),
    };

    const deps: ClaimPairingDeps = {
      isFailureLimited: async (uid, nowMs) => {
        const recent = (state.failures.get(uid) ?? []).filter((t) => t > nowMs - 10 * 60_000);
        return recent.length >= 5;
      },
      recordFailure: async (uid, nowMs) => {
        const recent = (state.failures.get(uid) ?? []).filter((t) => t > nowMs - 10 * 60_000);
        recent.push(nowMs);
        state.failures.set(uid, recent);
      },
      runClaimTransaction: async (fn) => {
        // Stage writes and only commit if fn succeeds (simulating real Firestore rollback on abort!)
        const pendingOps: Array<() => void> = [];
        const tx: ClaimTxStore = {
          getPairingCode: async (code) => state.codes.get(code) ?? null,
          getHome: async (homeId) => state.homes.get(homeId) ?? null,
          getMember: async (homeId, uid) => state.members.get(`${homeId}/${uid}`) ?? null,
          getUser: async (uid) => state.users.get(uid) ?? null,
          createMember: (homeId, uid, member) => {
            pendingOps.push(() => {
              state.members.set(`${homeId}/${uid}`, {
                role: member.role,
                displayName: member.displayName,
                fcmTokens: [],
                joinedAt: makeTs(NOW),
              });
            });
          },
          addHomeToUser: (uid, homeId, displayName, userExists) => {
            pendingOps.push(() => {
              if (userExists) {
                const u = state.users.get(uid)!;
                if (!u.homes.includes(homeId)) u.homes.push(homeId);
              } else {
                state.users.set(uid, { displayName, homes: [homeId] });
              }
            });
          },
          markCodeUsed: (code, uid) => {
            pendingOps.push(() => {
              const c = state.codes.get(code)!;
              state.codes.set(code, { ...c, usedBy: uid });
            });
          },
        };

        const result = await fn(tx);
        for (const op of pendingOps) op();
        return result;
      },
      now: () => NOW,
    };

    return { state, deps };
  }

  it('derives role strictly from stored pairingCodes/{code}.role and ignores client-supplied role (§29.3)', async () => {
    const { state, deps } = makeEnv([
      '654321',
      {
        homeId: 'home_1',
        role: 'caregiver',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW + 60_000),
      },
    ]);

    // Attacker passes role: 'owner' in request payload
    const result = await claimPairingCodeCore(
      deps,
      { uid: 'cg-1', isAnonymous: false, displayName: 'Priya' },
      { code: '654321', role: 'owner' },
    );

    expect(result).toEqual({
      homeId: 'home_1',
      homeName: "Mum's flat",
      role: 'caregiver',
    });
    expect(state.members.get('home_1/cg-1')?.role).toBe('caregiver');
    expect(state.users.get('cg-1')?.homes).toEqual(['home_1']);
    expect(state.codes.get('654321')?.usedBy).toBe('cg-1');
  });

  it('allows anonymous auth for hub role, but rejects anonymous auth for caregiver role (§11.5)', async () => {
    const hubEnv = makeEnv([
      '100200',
      {
        homeId: 'home_1',
        role: 'hub',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW + 60_000),
      },
    ]);

    const hubRes = await claimPairingCodeCore(
      hubEnv.deps,
      { uid: 'anon-hub-1', isAnonymous: true },
      { code: '100200', deviceName: 'Kitchen Laptop', role: 'owner' },
    );
    expect(hubRes.role).toBe('hub');
    expect(hubEnv.state.members.get('home_1/anon-hub-1')?.role).toBe('hub');
    expect(hubEnv.state.members.get('home_1/anon-hub-1')?.displayName).toBe('Kitchen Laptop');

    const cgEnv = makeEnv([
      '200300',
      {
        homeId: 'home_1',
        role: 'caregiver',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW + 60_000),
      },
    ]);

    await expect(
      claimPairingCodeCore(
        cgEnv.deps,
        { uid: 'anon-user', isAnonymous: true },
        { code: '200300' },
      ),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    // Code must remain unused and failure recorded outside aborted transaction
    expect(cgEnv.state.codes.get('200300')?.usedBy).toBeUndefined();
    expect(cgEnv.state.failures.get('anon-user')?.length).toBe(1);
  });

  it('enforces synchronous expiration even before Firestore TTL deletes the code', async () => {
    const { state, deps } = makeEnv([
      '999888',
      {
        homeId: 'home_1',
        role: 'hub',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW - 1000), // expired 1s ago, still in DB
      },
    ]);

    await expect(
      claimPairingCodeCore(deps, { uid: 'u-1', isAnonymous: true }, { code: '999888' }),
    ).rejects.toMatchObject({ code: 'deadline-exceeded' });
    expect(state.members.size).toBe(0);
    expect(state.failures.get('u-1')?.length).toBe(1);
  });

  it('rejects already-used codes with already-exists', async () => {
    const { deps } = makeEnv([
      '777666',
      {
        homeId: 'home_1',
        role: 'caregiver',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW + 60_000),
        usedBy: 'other-user',
      },
    ]);

    await expect(
      claimPairingCodeCore(deps, { uid: 'u-2', isAnonymous: false }, { code: '777666' }),
    ).rejects.toMatchObject({ code: 'already-exists' });
  });

  it('persists failed attempts outside aborted transactions and blocks after 5 failures in 10 min (§29.3)', async () => {
    const { state, deps } = makeEnv([
      '123456',
      {
        homeId: 'home_1',
        role: 'hub',
        createdBy: 'owner-1',
        expiresAt: makeTs(NOW + 60_000),
      },
    ]);

    for (let i = 0; i < 5; i++) {
      await expect(
        claimPairingCodeCore(deps, { uid: 'brute-uid', isAnonymous: true }, { code: `00000${i}` }),
      ).rejects.toThrow(AppError);
    }

    expect(state.failures.get('brute-uid')?.length).toBe(5);

    // 6th attempt — even with the VALID code — must now be blocked with resource-exhausted!
    await expect(
      claimPairingCodeCore(deps, { uid: 'brute-uid', isAnonymous: true }, { code: '123456' }),
    ).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(state.codes.get('123456')?.usedBy).toBeUndefined();
  });
});
