/**
 * Sequence guard for async work where only the newest request may land (worker simulations).
 * Each request takes a ticket from `next()`; a result is applied only while `isLatest(ticket)` is true, so a slow,
 * older result can never overwrite a newer one, whatever order the worker answers in.
 */
export interface LatestGuard {
  next(): number;
  isLatest(ticket: number): boolean;
}

export function createLatestGuard(): LatestGuard {
  let current = 0;
  return {
    next: () => ++current,
    isLatest: (ticket) => ticket === current,
  };
}
