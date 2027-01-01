// The app's state: plain values, replaced (never mutated) through set().

export function createStore(initial) {
  let state = { ...initial };
  const subscribers = new Set();
  return {
    get: () => state,
    set(patch) {
      const changed = new Set(Object.keys(patch).filter((key) => !Object.is(state[key], patch[key])));
      if (!changed.size) return;
      state = { ...state, ...patch };
      for (const sub of subscribers) {
        if (sub.keys.some((key) => changed.has(key))) sub.fn(state);
      }
    },
    subscribe(keys, fn) {
      const sub = { keys, fn };
      subscribers.add(sub);
      return () => subscribers.delete(sub);
    },
  };
}
