import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./fake.mjs";
import { gymNow, formatGymTime } from "../dist/rules.js";

const ref = { date: "2031-05-01", workout_id: "w-1", part_id: "part-1" };

test("scores are encoded by the part's score type", async (t) => {
  const { fake, connect } = await setup(t);
  const mcp = await connect();
  const log = async (scoreType, set) => {
    fake.state.part.scoreType = scoreType;
    const { score } = await mcp.ok("log_workout_score", { ...ref, sets: [set] });
    return [fake.calls("WorkoutLogScore").at(-1).variables.sets[0], score];
  };
  const pair = (primaryScore, secondaryScore) => ({ primaryScore, secondaryScore });

  assert.deepEqual(await log("Weight", { reps: 5, weight: 102.5 }), [pair(5, 102.5), "5 reps x 102.5 kg"]);
  assert.deepEqual(await log("Time", { minutes: 12, seconds: 5 }), [pair(12, 5), "12:05"]);
  assert.deepEqual(await log("Rounds/Reps", { rounds: 7, reps: 3 }), [pair(7, 3), "7 rounds + 3 reps"]);
  assert.deepEqual(await log("Completion", { done: true }), [pair(1, 0), "done"]);
  assert.deepEqual(await log("Calories", { count: 80 }), [pair(80, 0), "80"]);

  const sent = fake.calls("WorkoutLogScore").length;
  const rejected = (scoreType, set) => {
    fake.state.part.scoreType = scoreType;
    return mcp.fail("log_workout_score", { ...ref, sets: [set] });
  };
  assert.match(await rejected("Time", { reps: 5, weight: 100 }), /\{minutes, seconds\}/);
  assert.match(await rejected("Weight", { reps: 5 }), /\{reps, weight\}/);
  assert.match(await rejected("No Score", { count: 1 }), /takes no score/);
  assert.match(await rejected("Comment Only", { count: 1 }), /takes no score/);
  assert.match(await rejected("Time", { minutes: 1, seconds: 60 }), /seconds/);
  assert.equal(fake.calls("WorkoutLogScore").length, sent);
});

test("the read tools answer in compact form without contact details", async (t) => {
  const { connect } = await setup(t);
  const mcp = await connect();

  const membership = await mcp.ok("get_membership");
  assert.equal(membership.name, "Me Member");
  assert.equal(membership.plans[0].usage.limit, "unlimited");
  assert.deepEqual(membership.linked_accounts, ["Kid Member"]);
  assert.doesNotMatch(JSON.stringify(membership), /@|Secret Street|32470000000/);

  const { workouts } = await mcp.ok("get_workouts", { date: "2031-05-01" });
  assert.deepEqual(workouts.map((w) => [w.workout_id, w.class_type_id, w.parts[0].part_id]), [["w-1", "11", "part-1"]]);
  assert.equal((await mcp.ok("get_workout_scores", ref)).scores[0].score, "12 reps x 5 kg");
  assert.equal((await mcp.ok("get_my_score_history", { keyword: "squat" })).results[0].score, "5 reps x 100 kg");
  assert.equal((await mcp.ok("find_benchmarks", { search: "fr" })).benchmarks[0].title, "Fran");
  assert.equal((await mcp.ok("list_events", { from: "2031-05-01", to: "2031-05-02" })).events[0].i_am_registered, true);
  assert.equal((await mcp.ok("get_attendance", { from: "2026-01-01", to: "2026-02-01" })).stats.allTime, 4);
  const [appointment] = (await mcp.ok("list_appointments")).types;
  assert.deepEqual([appointment.credits, appointment.duration_minutes], [2, 60]);
  assert.deepEqual(await mcp.ok("list_appointment_slots", { appointment_type_id: "apt", date: "2031-05-01" }), { slots: [] });
  assert.match(await mcp.fail("list_events", { from: "2031-01-01", to: "2031-06-01" }), /60 days/);

  const { tools } = await mcp.client.listTools();
  const writes = tools.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name);
  assert.deepEqual(writes, ["book_class", "join_waitlist", "cancel_reservation", "check_in", "log_workout_score"]);
});

test("the gym clock follows both sides of a DST change", () => {
  const at = (iso) => formatGymTime(gymNow(Date.parse(iso), "Europe/Brussels"));
  assert.equal(at("2031-03-30T00:59:00Z"), "2031-03-30 01:59");
  assert.equal(at("2031-03-30T01:00:00Z"), "2031-03-30 03:00");
  assert.equal(at("2031-10-26T00:30:00Z"), "2031-10-26 02:30");
  assert.equal(at("2031-10-26T01:30:00Z"), "2031-10-26 02:30");
});
