/**
 * Keeps counting-rule counters on the hub across reloads (localStorage, per home).
 * Counters only cover the current schedule windows; old windows roll over on load.
 */
import type { CounterStore, RuleCounter } from './engine';

const KEY_PREFIX = 'lookout.ruleCounters.';

export function localCounterStore(homeId: string, storage: Storage | undefined = globalThis.localStorage): CounterStore {
  const key = `${KEY_PREFIX}${homeId}`;
  return {
    load(): RuleCounter[] {
      if (!storage) return [];
      try {
        const raw = storage.getItem(key);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
          ? parsed.filter((c): c is RuleCounter => typeof c?.ruleId === 'string' && Number.isFinite(c?.count))
          : [];
      } catch {
        return [];
      }
    },
    save(counters: RuleCounter[]): void {
      storage?.setItem(key, JSON.stringify(counters.slice(0, 100)));
    },
  };
}
