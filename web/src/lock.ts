// A one-request-at-a-time guard for the question box (App.tsx).
/** A flag that is set and read in the same tick. State from useState is only new on the next render, so two submits in one tick would both pass `if (busy)`. */
export function createLock() {
  let held = false;
  return {
    /** True for the first caller; false while the lock is held. */
    acquire(): boolean {
      if (held) return false;
      held = true;
      return true;
    },
    /** Free the lock for the next caller. Safe to call when it is not held. */
    release() {
      held = false;
    },
  };
}
