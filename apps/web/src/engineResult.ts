import { ZodError } from "zod";

/** First issue of an engine ZodError as { field, message }, or null when `e` is not a ZodError. */
export function zodMessage(e: unknown): { field: string; message: string } | null {
  if (!(e instanceof ZodError)) return null;
  const issue = e.issues[0];
  return { field: String(issue?.path[0] ?? ""), message: issue?.message ?? "Isian tidak valid." };
}

export type EngineResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * Run an engine helper that throws ZodError on bad input (safe to call during render): the value, or the
 * engine's Indonesian message. Any other error is a bug and is rethrown.
 */
export function tryEngine<T>(fn: () => T): EngineResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    const z = zodMessage(e);
    if (!z) throw e;
    return { ok: false, message: z.message };
  }
}

/** Route distance usable for per-route conversions: finite and > 0 km, else null (no route, or a 0 km route). */
export function usableRouteKm(km: number | null | undefined): number | null {
  return km !== null && km !== undefined && Number.isFinite(km) && km > 0 ? km : null;
}
