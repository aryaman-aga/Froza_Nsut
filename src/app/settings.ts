import type { EventBus, Settings, SettingsStore } from '../core/contracts';
import { DEFAULT_SETTINGS, STORAGE_SETTINGS } from '../core/config';

/** Settings persisted in localStorage; falls back to memory when storage is unavailable. Emits settings:changed. */
export function createSettingsStore(events: EventBus | null, key = STORAGE_SETTINGS): SettingsStore {
  const value: Settings = structuredClone(DEFAULT_SETTINGS);
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>;
      for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
        if (saved[k] === undefined) continue;
        const def = DEFAULT_SETTINGS[k];
        if (def && typeof def === 'object') (value as any)[k] = { ...(def as object), ...(saved[k] as object) };
        else (value as any)[k] = saved[k];
      }
    }
  } catch {
    /* storage blocked or corrupt: defaults */
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const store: SettingsStore = {
    get value() { return value; },
    set(k, v) {
      (value as any)[k] = v;
      events?.emit('settings:changed', { key: k });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => store.save(), 300);
    },
    save() {
      try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* memory only */ }
    },
  };
  return store;
}
