import type { PushPressApi } from "./api.js";
import { formatGymTime, gymDate, gymNow, parseGymTime, type GymTime } from "./rules.js";

export async function gymClock(api: PushPressApi) {
  const timezone = await api.timezone();
  const now: GymTime = gymNow(Date.now(), timezone);
  return { timezone, now, today: gymDate(now) };
}

/** Formats a gym wall-clock string, passing through anything that is not one. */
export function showTime(raw: string): string {
  return /^\d{4}-\d\d-\d\d[T ]/.test(raw) ? formatGymTime(parseGymTime(raw)) : raw;
}

/** At most four requests in flight. */
export async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += 4) results.push(...(await Promise.all(items.slice(i, i + 4).map(run))));
  return results;
}
