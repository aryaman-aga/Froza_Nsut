import type { EventBus, GameEvents } from './contracts';

/** Typed synchronous event bus. A throwing listener is logged and doesn't stop the others. */
export function createEventBus(): EventBus {
  const map = new Map<keyof GameEvents, Set<(e: unknown) => void>>();
  return {
    on(type, fn) {
      let set = map.get(type);
      if (!set) map.set(type, (set = new Set()));
      set.add(fn as (e: unknown) => void);
      return () => { set!.delete(fn as (e: unknown) => void); };
    },
    emit(type, e) {
      const set = map.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(e); } catch (err) { console.error(`[events] listener for ${String(type)} failed`, err); }
      }
    },
  };
}
