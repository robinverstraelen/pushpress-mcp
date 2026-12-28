// Shapes of the PushPress responses. Lenient about null and number-versus-string,
// because only the field names are known for certain.
import { z } from "zod";

export const text = z.string().nullish().transform((v) => v ?? "");
export const id = z.union([z.string(), z.number()]).nullish().transform((v) => String(v ?? ""));
export const num = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v)));
export const flag = z.boolean().nullish().transform((v) => v ?? false);
export const list = <T extends z.ZodType>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

export const person = z.object({ firstName: text, lastName: text }).nullish();
export const fullName = (p: { firstName: string; lastName: string } | null | undefined): string =>
  p ? `${p.firstName} ${p.lastName}`.trim() : "";

const named = z.object({ name: text }).nullish();

const Usage = z.object({
  limit: num,
  period: text,
  periodStart: id,
  periodEnd: id,
  checkins: num,
  reservations: num,
  lateCancels: num,
  waitlists: num,
  noShows: num,
  available: num,
});

export const Profile = z.object({
  profile: z.object({
    clientUserUuid: z.string(),
    firstName: text,
    lastName: text,
    subscriptions: list(
      z.object({
        subscriptionUuid: text,
        status: text,
        currentPeriodUsage: Usage.nullish(),
        planObject: z
          .object({ name: text, allowCheckins: flag, acceptedTypeUuids: list(z.object({ uuid: text })) })
          .nullish(),
      }),
    ),
    linkedAccounts: list(z.object({ firstName: text, lastName: text })),
  }),
});

export const Classes = z.object({
  classes: list(
    z.object({
      uuid: z.string(),
      title: text,
      attendanceCap: num,
      classType: text,
      spotsAvailable: num,
      registrationStartOffset: num,
      registrationEndOffset: num,
      startTime: z.string(),
      endTime: z.string(),
      location: named,
      mainCoach: person,
    }),
  ),
});

export const ClassDetail = z.object({
  getClass: z
    .object({
      uuid: z.string(),
      title: text,
      price: num,
      description: text,
      attendanceCap: num,
      spotsAvailable: num,
      registrationStartOffsetInMins: num,
      registrationEndOffsetInMins: num,
      registrationLateCancelOffset: num,
      rawStartTime: z.string(),
      rawEndTime: z.string(),
      location: named,
      mainCoach: person,
      assistantCoach: person,
      registrations: list(
        z.object({ name: text, waitlistPriority: num, uuid: text, status: text, userUuid: text }),
      ),
      type: z.object({ uuid: text, name: text }).nullish(),
    })
    .nullish(),
});

export const Reservations = z.object({
  reservations: list(
    z.object({
      id,
      uuid: text,
      reservationTitle: text,
      calendarItemUuid: text,
      isCancelled: flag,
      lateCancel: flag,
      waitlisted: flag,
      clientUserUuid: text,
      rawStartTime: z.string(),
      rawEndTime: text,
      rawStatus: text,
      calendarItem: z.object({ calendarItemType: named, location: named, mainCoach: person }).nullish(),
    }),
  ),
});

export const Documents = z.object({
  documents: list(z.object({ title: text, signed: z.boolean().nullish() })),
});

export const Events = z.object({
  events: list(
    z.object({
      uuid: z.string(),
      title: text,
      price: num,
      isAllDay: flag,
      startTime: z.string(),
      endTime: text,
      registrations: list(z.object({ userUuid: text })),
    }),
  ),
});

export const Attendances = z.object({ attendances: list(z.object({ type: text, startTime: text, title: text })) });

export const AttendanceStats = z.object({
  getAttendanceStats: z.object({ week: num, month: num, year: num, allTime: num }).nullish(),
});

const appointmentType = z.object({ uuid: text, name: text, duration: num, lateCancel: num });
export const AppointmentTypes = z.object({ types: list(appointmentType) });
export const AppointmentHistory = z.object({
  history: list(
    z.object({
      uuid: text,
      rawStartTime: text,
      rawEndTime: text,
      eventStatus: text,
      staff: person,
      type: appointmentType.nullish(),
    }),
  ),
});
export const AppointmentCredits = z.object({ counts: list(z.object({ appointmentTypeUuid: text, count: num })) });
export const AppointmentSlots = z.object({ slots: list(z.object({ rawStartTime: text, rawEndTime: text })) });

export const WorkoutTypes = z.object({ workoutTypes: list(z.object({ name: text, uid: id })) });

const sets = list(z.object({ primaryScore: num, secondaryScore: num }));

export const Score = z.object({
  id,
  division: text,
  rawDate: id,
  athleteDisplayName: text,
  rawUnit: text,
  primaryScore: num,
  secondaryScore: num,
  athleteComment: text,
  mine: flag,
  sets,
});

export const WorkoutPart = z.object({
  workoutPartUid: id,
  description: text,
  scoreType: text,
  title: text,
  workoutTitle: text,
  athletesNotes: text,
  coachesNotes: text,
  sets: z.unknown().optional(),
  divisions: z.unknown().optional(),
  rawUnit: text,
  score: Score.nullish(),
});

export const WorkoutOfDay = z.object({
  workoutOfDay: z
    .object({ uid: id, workoutUid: id, classTypeId: id, title: text, parts: list(WorkoutPart) })
    .nullish(),
});

export const WorkoutPartResult = z.object({ workoutPart: WorkoutPart.nullish() });
export const Scores = z.object({ workoutGetScores: z.object({ scores: list(Score) }).nullish() });
export const LoggedScore = z.object({ workoutLogScore: Score.nullish() });

export const ScoreHistory = z.object({
  scoreHistory: list(
    z.object({
      workoutUid: id,
      primaryScore: num,
      secondaryScore: num,
      workoutDateRaw: id,
      workoutTitle: text,
      workoutPartUid: id,
      title: text,
      scoreType: text,
      measurementUnit: text,
    }),
  ),
});

export const Benchmarks = z.object({
  benchmarks: list(z.object({ workoutUid: id, title: text, workoutTitle: text })),
});
