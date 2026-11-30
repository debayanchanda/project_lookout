import { AppError, assertSafeId, sanitizeText } from './errors';
import { isValidIanaTimeZone } from './time';
import type { HomeSettings, Role, Zone, ZoneType } from './types';

export interface AuthInfo {
  uid: string;
  isAnonymous: boolean;
  displayName?: string;
}

export interface CreateHomeInput {
  name?: unknown;
  timezone?: unknown;
  consentConfirmed?: unknown;
  settings?: unknown;
  displayName?: unknown;
}

export interface ValidatedCreateHomeInput {
  name: string;
  timezone: string;
  settings: HomeSettings;
  displayName: string;
}

export interface CreateDemoHomeInput {
  name?: unknown;
  timezone?: unknown;
  zones?: unknown;
  displayName?: unknown;
}

export interface ValidatedDemoHomeInput {
  name: string;
  timezone: string;
  zones: Zone[];
  displayName: string;
}

export type PrivacyMinutes = 0 | 15 | 30 | 60;

export interface ApplyPrivacyInput {
  homeId?: unknown;
  minutes?: unknown;
  commandId?: unknown;
}

export interface ValidatedApplyPrivacyInput {
  homeId: string;
  minutes: PrivacyMinutes;
  commandId?: string;
}

export interface RemoveMemberInput {
  homeId?: unknown;
  targetUid?: unknown;
}

const VALID_ZONE_TYPES = new Set<ZoneType>(['normal', 'bed', 'sofa', 'ignore', 'exit']);
const VALID_PRIVACY_MINUTES = new Set<number>([0, 15, 30, 60]);

export function validateHomeSettings(raw: unknown): HomeSettings {
  if (raw === undefined || raw === null) {
    return {
      cloudFramesAllowed: true,
      alertImagesEnabled: false,
      strictLocal: false,
    };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('invalid-argument', 'settings must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  const strictLocal =
    obj.strictLocal === undefined
      ? false
      : typeof obj.strictLocal === 'boolean'
        ? obj.strictLocal
        : (() => {
            throw new AppError('invalid-argument', 'settings.strictLocal must be a boolean.');
          })();
  const cloudFramesRaw =
    obj.cloudFramesAllowed === undefined
      ? !strictLocal
      : typeof obj.cloudFramesAllowed === 'boolean'
        ? obj.cloudFramesAllowed
        : (() => {
            throw new AppError(
              'invalid-argument',
              'settings.cloudFramesAllowed must be a boolean.',
            );
          })();
  const alertImagesEnabled =
    obj.alertImagesEnabled === undefined
      ? false
      : typeof obj.alertImagesEnabled === 'boolean'
        ? obj.alertImagesEnabled
        : (() => {
            throw new AppError(
              'invalid-argument',
              'settings.alertImagesEnabled must be a boolean.',
            );
          })();

  return {
    strictLocal,
    cloudFramesAllowed: strictLocal ? false : cloudFramesRaw,
    alertImagesEnabled: strictLocal ? false : alertImagesEnabled,
  };
}

export function validateCreateHomeInput(
  auth: AuthInfo | null,
  raw: CreateHomeInput | undefined,
): ValidatedCreateHomeInput {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }
  if (auth.isAnonymous) {
    throw new AppError('permission-denied', 'Google sign-in is required to create a home.');
  }

  const data = raw ?? {};
  if (typeof data.name !== 'string') {
    throw new AppError('invalid-argument', 'Home name is required.');
  }
  const name = data.name.trim();
  if (name.length < 1 || name.length > 80) {
    throw new AppError('invalid-argument', 'Home name must be between 1 and 80 characters.');
  }

  if (!isValidIanaTimeZone(data.timezone)) {
    throw new AppError('invalid-argument', 'A valid IANA time zone is required.');
  }
  const timezone = data.timezone.trim();

  if (data.consentConfirmed !== true) {
    throw new AppError(
      'invalid-argument',
      'Consent confirmation is required before creating a home.',
    );
  }

  const settings = validateHomeSettings(data.settings);
  const displayName = sanitizeText(data.displayName, 100) ?? auth.displayName ?? 'Owner';

  return { name, timezone, settings, displayName };
}

export function validateZones(raw: unknown): Zone[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new AppError('invalid-argument', 'zones must be an array of at most 20 zones.');
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new AppError('invalid-argument', `Invalid zone at index ${idx}.`);
    }
    const z = item as Record<string, unknown>;
    const id = typeof z.id === 'string' && z.id.trim().length > 0 ? z.id.trim().slice(0, 64) : `zone_${idx}`;
    const name = typeof z.name === 'string' && z.name.trim().length > 0 ? z.name.trim().slice(0, 64) : `Zone ${idx + 1}`;
    const type = z.type as ZoneType;
    if (!VALID_ZONE_TYPES.has(type)) {
      throw new AppError('invalid-argument', `Invalid zone type at index ${idx}.`);
    }
    if (!Array.isArray(z.points) || z.points.length < 3 || z.points.length > 32) {
      throw new AppError('invalid-argument', `Zone "${name}" must have 3..32 polygon points.`);
    }
    const points: [number, number][] = z.points.map((pt) => {
      if (
        !Array.isArray(pt) ||
        pt.length !== 2 ||
        typeof pt[0] !== 'number' ||
        typeof pt[1] !== 'number' ||
        !Number.isFinite(pt[0]) ||
        !Number.isFinite(pt[1]) ||
        pt[0] < 0 ||
        pt[0] > 1 ||
        pt[1] < 0 ||
        pt[1] > 1
      ) {
        throw new AppError('invalid-argument', `Invalid normalized polygon point in zone "${name}".`);
      }
      return [pt[0], pt[1]];
    });
    return { id, name, type, points };
  });
}

export function validateDemoHomeInput(
  auth: AuthInfo | null,
  raw: CreateDemoHomeInput | undefined,
): ValidatedDemoHomeInput {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const nameRaw = typeof data.name === 'string' ? data.name.trim() : '';
  const name = nameRaw.length > 0 ? nameRaw.slice(0, 80) : "Demo: Mum's flat";
  const timezone = isValidIanaTimeZone(data.timezone) ? data.timezone.trim() : 'UTC';
  const zones = validateZones(data.zones);
  const displayName = sanitizeText(data.displayName, 100) ?? auth.displayName ?? 'Demo visitor';

  return { name, timezone, zones, displayName };
}

export function validateApplyPrivacyInput(
  auth: AuthInfo | null,
  raw: ApplyPrivacyInput | undefined,
): ValidatedApplyPrivacyInput {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  if (typeof data.minutes !== 'number' || !VALID_PRIVACY_MINUTES.has(data.minutes)) {
    throw new AppError('invalid-argument', 'minutes must be one of 0, 15, 30, or 60.');
  }
  const commandId =
    data.commandId !== undefined && data.commandId !== null && data.commandId !== ''
      ? assertSafeId(data.commandId, 'commandId')
      : undefined;

  return {
    homeId,
    minutes: data.minutes as PrivacyMinutes,
    commandId,
  };
}

export function computePrivacyUntilMs(minutes: PrivacyMinutes, nowMs: number): number | null {
  if (minutes === 0) return null;
  return nowMs + minutes * 60_000;
}

export function assertCanRemoveMember(params: {
  callerRole: Role | null;
  targetRole: Role | null;
  ownerCount: number;
}): void {
  if (params.callerRole !== 'owner') {
    throw new AppError('permission-denied', 'Only the home owner can remove members.');
  }
  if (!params.targetRole) {
    throw new AppError('not-found', 'Member not found in this home.');
  }
  if (params.targetRole === 'owner' && params.ownerCount <= 1) {
    throw new AppError('failed-precondition', 'Cannot remove the last owner of a home.');
  }
}

export function validateRemoveMemberInput(
  auth: AuthInfo | null,
  raw: RemoveMemberInput | undefined,
): { homeId: string; targetUid: string } {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }
  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  const targetUid = assertSafeId(data.targetUid, 'targetUid');
  return { homeId, targetUid };
}
