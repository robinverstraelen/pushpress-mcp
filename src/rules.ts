// Booking rules as the PushPress web client applies them. See docs/API.md.

/** Milliseconds on the gym's wall clock, encoded as if that clock were UTC. */
export type GymTime = number & { readonly __brand: "GymTime" };

const MINUTE = 60_000;

/** PushPress suffixes class times with Z, but the digits are the gym's wall clock. */
export function parseGymTime(raw: string): GymTime {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?/.exec(raw);
  if (!m) throw new Error(`Unreadable time from PushPress: ${JSON.stringify(raw)}`);
  const [, year, month, day, hour = 0, minute = 0, second = 0] = m;
  return Date.UTC(+year!, +month! - 1, +day!, +hour, +minute, +second) as GymTime;
}

/** Converts a real instant to the reading on a clock in `timeZone`. */
export function gymNow(now: number, timeZone: string): GymTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) as GymTime;
}

export const formatGymTime = (t: GymTime): string => new Date(t).toISOString().slice(0, 16).replace("T", " ");

export const gymDate = (t: GymTime): string => new Date(t).toISOString().slice(0, 10);

export const addMinutes = (t: GymTime, minutes: number): GymTime => (t + minutes * MINUTE) as GymTime;

export const addDays = (date: string, days: number): string => gymDate(addMinutes(parseGymTime(date), days * 1440));

export type BookingWindow =
  | { state: "open" }
  | { state: "not_open_yet"; opensAt: GymTime }
  | { state: "closed"; closedAt: GymTime };

/** Offsets are minutes added to the class start. A start offset of 0 means always open. */
export function bookingWindow(
  cls: { start: GymTime; startOffset: number; endOffset: number },
  now: GymTime,
): BookingWindow {
  const closesAt = addMinutes(cls.start, cls.endOffset);
  if (now > closesAt) return { state: "closed", closedAt: closesAt };
  const opensAt = addMinutes(cls.start, cls.startOffset);
  if (cls.startOffset !== 0 && now < opensAt) return { state: "not_open_yet", opensAt };
  return { state: "open" };
}

export function lateCancel(cls: { start: GymTime; lateCancelOffset: number }, now: GymTime) {
  const deadline = addMinutes(cls.start, cls.lateCancelOffset);
  return { deadline, isLate: now > deadline };
}

export function checkInWindow(cls: { start: GymTime; end: GymTime; endOffset: number }, now: GymTime) {
  const length = (cls.end - cls.start) / MINUTE;
  const closesAt = addMinutes(cls.end, Math.max(30, cls.endOffset - length));
  return { open: gymDate(now) === gymDate(cls.start) && now <= closesAt, day: gymDate(cls.start), closesAt };
}

export const hasFreeSpot = (spotsAvailable: number | null): boolean => spotsAvailable === null || spotsAvailable > 0;

export interface Plan {
  id: string;
  name: string;
  status: string;
  allowCheckins: boolean;
  acceptedTypeIds: string[];
}

export type Eligibility =
  | { ok: true; plans: [Plan, ...Plan[]] }
  | { ok: false; reason: string };

export function eligiblePlans(plans: Plan[], classTypeId: string): Eligibility {
  if (plans.length === 0) return { ok: false, reason: "your account has no membership plan" };
  if (plans.every((p) => p.status === "alert"))
    return { ok: false, reason: "every plan on your account is in alert status (usually a billing problem)" };
  const [first, ...rest] = plans.filter(
    (p) =>
      p.status !== "paused" &&
      p.allowCheckins &&
      (p.acceptedTypeIds.length === 0 || p.acceptedTypeIds.includes(classTypeId)),
  );
  if (first) return { ok: true, plans: [first, ...rest] };
  return { ok: false, reason: "none of your plans covers this class type (or the plan is paused or has no check-ins)" };
}

export type HeldStatus = "reserved" | "checkedin" | "waitlisted";

const squash = (status: string) => status.toLowerCase().replace(/[^a-z]/g, "");

/**
 * The plan to book with when the member named none. The app asks every time several plans qualify.
 * A plan that lists the class type beats one with no list, such as an insurance add-on.
 */
export function defaultPlan(plans: Plan[], classTypeId: string): Plan | undefined {
  const listed = plans.filter((p) => p.acceptedTypeIds.includes(classTypeId));
  const candidates = listed.length > 0 ? listed : plans;
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** The status under which someone holds a place, or null when they do not. */
export function heldStatus(status: string): HeldStatus | null {
  const s = squash(status);
  return s === "reserved" || s === "checkedin" || s === "waitlisted" ? s : null;
}

export const isCancelledStatus = (status: string): boolean => ["cancelled", "latecancel"].includes(squash(status));

export interface Registration {
  id: string;
  userId: string;
  name: string;
  status: string;
  waitlistPriority: number | null;
}

export function attendees(registrations: Registration[], myUserId: string) {
  return registrations
    .filter((r) => !isCancelledStatus(r.status))
    .map((r) => {
      const waitlisted = heldStatus(r.status) === "waitlisted";
      return {
        name: r.name,
        status: r.status,
        ...(waitlisted && r.waitlistPriority !== null && { waitlist_position: r.waitlistPriority + 1 }),
        is_me: r.userId === myUserId,
      };
    })
    .sort((a, b) => (a.waitlist_position ?? 0) - (b.waitlist_position ?? 0));
}

export interface ScoreInput {
  reps?: number;
  weight?: number;
  minutes?: number;
  seconds?: number;
  rounds?: number;
  done?: boolean;
  count?: number;
}

interface ScoreKind {
  fields: (keyof ScoreInput)[];
  encode(set: Required<ScoreInput>): [primary: number, secondary: number];
  format(primary: number, secondary: number, unit: string): string;
}

const UNITS: Record<string, string> = { METRIC: "kg", IMPERIAL: "lb" };

const COUNT: ScoreKind = {
  fields: ["count"],
  encode: (s) => [s.count, 0],
  format: (p) => `${p}`,
};

const SCORE_KINDS: Record<string, ScoreKind> = {
  weight: {
    fields: ["reps", "weight"],
    encode: (s) => [s.reps, s.weight],
    format: (p, s, unit) => `${p} reps x ${s} ${UNITS[unit] ?? unit}`.trimEnd(),
  },
  time: {
    fields: ["minutes", "seconds"],
    encode: (s) => [s.minutes, s.seconds],
    format: (p, s) => `${p}:${String(s).padStart(2, "0")}`,
  },
  roundsreps: {
    fields: ["rounds", "reps"],
    encode: (s) => [s.rounds, s.reps],
    format: (p, s) => `${p} rounds + ${s} reps`,
  },
  completion: {
    fields: ["done"],
    encode: (s) => [s.done ? 1 : 0, 0],
    format: (p) => (p ? "done" : "not done"),
  },
};

/** null when the part takes no score. Every unlisted score type is a plain count. */
function scoreKind(scoreType: string): ScoreKind | null {
  // The app knows two spellings of each type, such as "Rounds/Reps" and "FOR_ROUNDS_REPS".
  const key = squash(scoreType).replace(/^for/, "");
  if (["", "noscore", "notscored", "commentonly", "comment"].includes(key)) return null;
  return SCORE_KINDS[key] ?? COUNT;
}

export function encodeSets(scoreType: string, sets: ScoreInput[]) {
  const kind = scoreKind(scoreType);
  if (!kind) throw new Error(`This workout part takes no score (score type "${scoreType}"). Pick a different part.`);
  const shape = `{${kind.fields.join(", ")}}`;
  return sets.map((set, i) => {
    const given = Object.entries(set).filter(([, v]) => v !== undefined).map(([k]) => k);
    if (given.length !== kind.fields.length || !kind.fields.every((f) => given.includes(f)))
      throw new Error(`Set ${i + 1} must be ${shape} for a "${scoreType}" score, got {${given.join(", ")}}.`);
    if (set.seconds !== undefined && set.seconds >= 60) throw new Error(`Set ${i + 1}: seconds must be below 60.`);
    const [primaryScore, secondaryScore] = kind.encode(set as Required<ScoreInput>);
    return { primaryScore, secondaryScore };
  });
}

export function formatScore(scoreType: string, primary: number | null, secondary: number | null, unit = ""): string {
  if (primary === null) return "";
  const kind = scoreKind(scoreType) ?? COUNT;
  return kind.format(primary, secondary ?? 0, unit);
}
