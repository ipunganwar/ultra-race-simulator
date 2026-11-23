// Unit test (no browser page): the sequence guard App uses for worker results.
import { expect, test } from "@playwright/test";
import { createLatestGuard } from "../src/latest";

test("sequence guard: an older result resolving last never overwrites a newer one", async () => {
  const guard = createLatestGuard();
  const applied: string[] = [];
  const run = (label: string, ms: number): Promise<void> => {
    const ticket = guard.next();
    return new Promise<void>((resolve) => setTimeout(resolve, ms)).then(() => {
      if (guard.isLatest(ticket)) applied.push(label);
    });
  };
  // Request A is slow, B (newer) answers first, then A arrives late.
  await Promise.all([run("A", 60), run("B", 10)]);
  expect(applied).toEqual(["B"]);

  // Tickets only grow; the newest is the only one accepted.
  const t1 = guard.next();
  const t2 = guard.next();
  expect(guard.isLatest(t1)).toBe(false);
  expect(guard.isLatest(t2)).toBe(true);
});
