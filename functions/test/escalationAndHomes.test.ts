import { describe, expect, it } from 'vitest';
import { computeEscalationPlan } from '../src/escalationLogic';
import {
  assertCanRemoveMember,
  computePrivacyUntilMs,
  validateApplyPrivacyInput,
  validateCreateHomeInput,
  validateDemoHomeInput,
} from '../src/homesLogic';

describe('computeEscalationPlan (§10.3 & §11.5)', () => {
  const T0 = 1_764_400_000_000;
  const MIN = 60_000;

  it('at < 5 min: level 1, main only, next +2 min', () => {
    const plan = computeEscalationPlan(T0, T0 + 2 * MIN);
    expect(plan).toEqual({
      transition: 'escalate_repeat',
      newStatus: 'open',
      escalationLevel: 1,
      includeBackups: false,
      nextEscalationAtMs: T0 + 4 * MIN,
    });
  });

  it('at 5..14 min: level 2, main + backups, next +2 min', () => {
    const plan = computeEscalationPlan(T0, T0 + 5 * MIN);
    expect(plan).toEqual({
      transition: 'escalate_backup',
      newStatus: 'open',
      escalationLevel: 2,
      includeBackups: true,
      nextEscalationAtMs: T0 + 7 * MIN,
    });
  });

  it('at 15..59 min: level 2, main + backups, next +5 min', () => {
    const plan = computeEscalationPlan(T0, T0 + 15 * MIN);
    expect(plan).toEqual({
      transition: 'escalate_backup',
      newStatus: 'open',
      escalationLevel: 2,
      includeBackups: true,
      nextEscalationAtMs: T0 + 20 * MIN,
    });
  });

  it('at >= 60 min: marks unanswered with nextEscalationAtMs=null', () => {
    const plan = computeEscalationPlan(T0, T0 + 60 * MIN);
    expect(plan).toEqual({
      transition: 'unanswered',
      newStatus: 'unanswered',
      escalationLevel: 2,
      includeBackups: true,
      nextEscalationAtMs: null,
    });
  });
});

describe('homesLogic validation', () => {
  it('validates createHome inputs and requires non-anonymous auth + consentConfirmed === true', () => {
    const valid = validateCreateHomeInput(
      { uid: 'u1', isAnonymous: false, displayName: 'Priya' },
      { name: "Mum's flat", timezone: 'Asia/Kolkata', consentConfirmed: true },
    );
    expect(valid).toEqual({
      name: "Mum's flat",
      timezone: 'Asia/Kolkata',
      settings: { cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false },
      displayName: 'Priya',
    });

    // Strict local disables cloudFramesAllowed and alertImagesEnabled
    const strict = validateCreateHomeInput(
      { uid: 'u1', isAnonymous: false },
      {
        name: "Dad's home",
        timezone: 'America/New_York',
        consentConfirmed: true,
        settings: { strictLocal: true, cloudFramesAllowed: true, alertImagesEnabled: true },
      },
    );
    expect(strict.settings).toEqual({
      strictLocal: true,
      cloudFramesAllowed: false,
      alertImagesEnabled: false,
    });

    // Anonymous blocked
    expect(() =>
      validateCreateHomeInput(
        { uid: 'anon', isAnonymous: true },
        { name: 'Test', timezone: 'UTC', consentConfirmed: true },
      ),
    ).toThrow(/Google sign-in/);

    // Missing consent blocked
    expect(() =>
      validateCreateHomeInput(
        { uid: 'u1', isAnonymous: false },
        { name: 'Test', timezone: 'UTC', consentConfirmed: false },
      ),
    ).toThrow(/Consent/);

    // Invalid IANA timezone blocked
    expect(() =>
      validateCreateHomeInput(
        { uid: 'u1', isAnonymous: false },
        { name: 'Test', timezone: 'Mars/Olympus', consentConfirmed: true },
      ),
    ).toThrow(/IANA/);
  });

  it('allows anonymous auth for createDemoHome', () => {
    const res = validateDemoHomeInput({ uid: 'anon-1', isAnonymous: true }, {});
    expect(res.name).toBe("Demo: Mum's flat");
    expect(res.timezone).toBe('UTC');
  });

  it('validates applyPrivacyMode minutes in [0, 15, 30, 60] and computes privacyUntil', () => {
    const auth = { uid: 'hub-1', isAnonymous: true };
    expect(validateApplyPrivacyInput(auth, { homeId: 'h1', minutes: 30 })).toEqual({
      homeId: 'h1',
      minutes: 30,
      commandId: undefined,
    });
    expect(computePrivacyUntilMs(0, 1000)).toBeNull();
    expect(computePrivacyUntilMs(30, 1000)).toBe(1000 + 30 * 60_000);

    expect(() => validateApplyPrivacyInput(auth, { homeId: 'h1', minutes: 45 })).toThrow(
      /0, 15, 30, or 60/,
    );
  });

  it('prevents removing the last owner of a home', () => {
    expect(() =>
      assertCanRemoveMember({ callerRole: 'owner', targetRole: 'owner', ownerCount: 1 }),
    ).toThrow(/last owner/);

    expect(() =>
      assertCanRemoveMember({ callerRole: 'owner', targetRole: 'owner', ownerCount: 2 }),
    ).not.toThrow();

    expect(() =>
      assertCanRemoveMember({ callerRole: 'caregiver', targetRole: 'hub', ownerCount: 1 }),
    ).toThrow(/owner/);
  });
});
