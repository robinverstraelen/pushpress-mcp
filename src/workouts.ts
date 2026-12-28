import type { z } from "zod";
import { PushPressError, type PushPressApi } from "./api.js";
import { gymClock, inBatches, showTime } from "./context.js";
import { encodeSets, formatScore, type ScoreInput } from "./rules.js";
import * as wire from "./wire.js";

type Score = z.infer<typeof wire.Score>;
type Part = z.infer<typeof wire.WorkoutPart>;

export interface PartRef {
  date: string;
  workout_id: string;
  part_id: string;
  class_type_id?: string;
}

const numericId = (value: string | undefined) => (value && /^\d+$/.test(value) ? Number(value) : undefined);

function showResult(score: Score, part: Part) {
  const unit = score.rawUnit || part.rawUnit;
  const one = (s: { primaryScore: number | null; secondaryScore: number | null }) =>
    formatScore(part.scoreType, s.primaryScore, s.secondaryScore, unit);
  return {
    score: one(score),
    ...(score.sets.length > 1 && { sets: score.sets.map(one) }),
    division: score.division,
    ...(score.athleteComment && { comment: score.athleteComment }),
  };
}

export class Workouts {
  constructor(private readonly api: PushPressApi) {}

  async #part(ref: PartRef): Promise<Part> {
    const { workoutPart } = await this.api.query(
      "GetWorkoutPart",
      { workoutPartId: ref.part_id, workoutUid: ref.workout_id },
      wire.WorkoutPartResult,
    );
    if (!workoutPart) throw new PushPressError(`No workout part ${ref.part_id}. Get ids from get_workouts.`);
    return workoutPart;
  }

  async forDay(date: string | undefined, classType: string | undefined) {
    const day = date ?? (await gymClock(this.api)).today;
    const { workoutTypes } = await this.api.query("GetWorkoutTypes", { classDate: day }, wire.WorkoutTypes);
    const wanted = workoutTypes.filter((t) => !classType || t.name.toLowerCase() === classType.toLowerCase());
    const found = await inBatches(wanted, async (type) => {
      const { workoutOfDay } = await this.api.query(
        "GetWorkoutOfDay",
        { classDate: day, classTypeId: type.uid },
        wire.WorkoutOfDay,
      );
      return workoutOfDay
        .filter((w) => w.parts.length > 0)
        .map((w) => ({
          class_type: type.name,
          class_type_id: w.classTypeId || type.uid,
          workout_id: w.workoutUid || w.uid,
          title: w.title,
          parts: w.parts.map((p) => ({
            part_id: p.workoutPartUid,
            title: p.title || p.workoutTitle,
            description: p.description,
            score_type: p.scoreType,
            unit: p.rawUnit,
            sets: p.sets,
            divisions: p.divisions,
            ...(p.athletesNotes && { athletes_notes: p.athletesNotes }),
            ...(p.coachesNotes && { coaches_notes: p.coachesNotes }),
            ...(p.score && { my_score: showResult(p.score, p) }),
          })),
        }));
    });
    return { date: day, workouts: found.flat() };
  }

  async scores(ref: PartRef) {
    const [part, { workoutGetScores }] = await Promise.all([
      this.#part(ref),
      this.api.query(
        "GetWorkoutScores",
        {
          date: ref.date,
          workoutUid: ref.workout_id,
          workoutPartUid: ref.part_id,
          classTypeId: numericId(ref.class_type_id),
        },
        wire.Scores,
      ),
    ]);
    return {
      date: ref.date,
      title: part.title || part.workoutTitle,
      score_type: part.scoreType,
      scores: (workoutGetScores?.scores ?? []).map((s) => ({
        athlete: s.athleteDisplayName,
        ...showResult(s, part),
        is_me: s.mine,
      })),
    };
  }

  async logScore(ref: PartRef, sets: ScoreInput[], division: string, comment: string) {
    const part = await this.#part(ref);
    let encoded;
    try {
      encoded = encodeSets(part.scoreType, sets);
    } catch (error) {
      throw new PushPressError(`Score not logged. ${(error as Error).message}`);
    }
    const { workoutLogScore } = await this.api.query(
      "WorkoutLogScore",
      {
        workoutUid: ref.workout_id,
        workoutPartUid: ref.part_id,
        sets: encoded,
        athleteComment: comment,
        division,
        classTypeId: numericId(ref.class_type_id),
        date: ref.date,
      },
      wire.LoggedScore,
    );
    return {
      logged: true,
      date: ref.date,
      title: part.title || part.workoutTitle,
      ...(workoutLogScore && showResult(workoutLogScore, part)),
    };
  }

  async history(keyword: string) {
    const { scoreHistory } = await this.api.query("UserScoreHistory", { keyword }, wire.ScoreHistory);
    return {
      results: scoreHistory.map((r) => ({
        date: showTime(r.workoutDateRaw),
        workout: r.workoutTitle,
        part: r.title,
        score: formatScore(r.scoreType, r.primaryScore, r.secondaryScore, r.measurementUnit),
        score_type: r.scoreType,
        workout_id: r.workoutUid,
        part_id: r.workoutPartUid,
      })),
    };
  }

  async benchmarks(search: string) {
    const { benchmarks } = await this.api.query("GetBenchmarkWorkouts", { searchString: search }, wire.Benchmarks);
    return { benchmarks: benchmarks.map((b) => ({ workout_id: b.workoutUid, title: b.title || b.workoutTitle })) };
  }
}
