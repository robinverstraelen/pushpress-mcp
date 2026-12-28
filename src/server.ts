import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PushPressError, type PushPressApi } from "./api.js";
import { Member } from "./member.js";
import { Workouts } from "./workouts.js";

const date = z.iso.date().describe("YYYY-MM-DD in the gym's timezone");
const id = z.string().min(1);
const count = z.number().int().min(0);
const scoreSet = z.strictObject({
  reps: count.optional(),
  weight: z.number().min(0).optional(),
  minutes: count.optional(),
  seconds: count.max(59).optional(),
  rounds: count.optional(),
  done: z.boolean().optional(),
  count: z.number().min(0).optional(),
});
const partRef = {
  date,
  workout_id: id.describe("workout_id from get_workouts"),
  part_id: id.describe("part_id from get_workouts"),
  class_type_id: id.optional().describe("class_type_id from get_workouts"),
};
const range = (from: string, to: string, maxDays = Infinity) => {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (days < 0) throw new PushPressError("`to` is before `from`. Swap them.");
  if (days > maxDays) throw new PushPressError(`The range is limited to ${maxDays} days. Ask for a shorter one.`);
};

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const write = (destructive: boolean, idempotent: boolean): ToolAnnotations => ({
  readOnlyHint: false,
  destructiveHint: destructive,
  idempotentHint: idempotent,
});

/** Builds the use cases once. The returned factory makes a server per connection or request. */
export function createServerFactory(api: PushPressApi, version: string): () => McpServer {
  const member = new Member(api);
  const workouts = new Workouts(api);

  return () => {
    const server = new McpServer({ name: "pushpress-mcp", version });

    function tool<Shape extends z.ZodRawShape>(
      name: string,
      annotations: ToolAnnotations,
      description: string,
      shape: Shape,
      run: (args: z.output<z.ZodObject<Shape>>) => Promise<object>,
    ) {
      const handler = async (args: unknown) => {
        try {
          const result = (await run(args as z.output<z.ZodObject<Shape>>)) as Record<string, unknown>;
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
        } catch (error) {
          return { content: [{ type: "text" as const, text: explain(error) }], isError: true };
        }
      };
      server.registerTool(name, { description, annotations, inputSchema: z.object(shape) }, handler);
    }

    tool("get_membership", READ, "Your name, gym, timezone, membership plans with usage this period, and linked family accounts.", {}, () =>
      member.membership(),
    );
    tool(
      "list_classes",
      READ,
      "The class schedule. All times are gym local time. Shows spots (null means no limit), whether booking is open, and my_status for classes you hold.",
      {
        from: date.optional().describe("First day, default today"),
        days: z.number().int().min(1).max(14).default(1),
        class_type: z.string().optional().describe("Exact class type name, any case"),
        location: z.string().optional().describe("Exact location name, any case"),
        only_available: z.boolean().optional().describe("Only classes with a free spot whose booking has not closed"),
      },
      (args) => member.listClasses(args),
    );
    tool(
      "get_class",
      READ,
      "One class: details, booking window, late-cancel deadline and who is attending, including the waitlist order.",
      { class_id: id },
      ({ class_id }) => member.getClass(class_id),
    );
    tool("list_my_reservations", READ, "Your upcoming reservations and waitlist places, soonest first.", {}, () =>
      member.listReservations(),
    );
    tool("list_events", READ, "Gym events between two dates, at most 60 days apart.", { from: date, to: date }, async ({ from, to }) => {
      range(from, to, 60);
      return member.listEvents(from, to);
    });
    tool(
      "get_workouts",
      READ,
      "The programmed workouts for a day, with the ids needed to read and log scores.",
      { date: date.optional().describe("Default today"), class_type: z.string().optional() },
      (args) => workouts.forDay(args.date, args.class_type),
    );
    tool("get_workout_scores", READ, "The leaderboard for one workout part.", partRef, (args) => workouts.scores(args));
    tool(
      "get_my_score_history",
      READ,
      "Your past scores for a movement or workout.",
      { keyword: z.string().min(1).describe("For example 'back squat' or 'Fran'") },
      ({ keyword }) => workouts.history(keyword),
    );
    tool("find_benchmarks", READ, "Search benchmark workouts by name.", { search: z.string().min(1) }, ({ search }) =>
      workouts.benchmarks(search),
    );
    tool("get_attendance", READ, "Classes you attended between two dates, plus totals.", { from: date, to: date }, async ({ from, to }) => {
      range(from, to);
      return member.attendance(from, to);
    });
    tool("list_appointments", READ, "Appointment types, your appointment history and remaining credits.", {}, () =>
      member.appointments(),
    );
    tool(
      "list_appointment_slots",
      READ,
      "Open appointment slots on a day. Booking appointments is not supported here.",
      { appointment_type_id: id, date },
      (args) => member.appointmentSlots(args.appointment_type_id, args.date),
    );

    tool(
      "book_class",
      write(false, true),
      "Book a class for you. Safe to repeat: if you already hold a place it returns already: true. Pass plan_id only when asked to choose.",
      { class_id: id, plan_id: id.optional() },
      (args) => member.bookClass(args.class_id, args.plan_id),
    );
    tool(
      "join_waitlist",
      write(false, true),
      "Join the waitlist of a full class. leave_minutes_before_class is the advance notice you need: if no spot has opened by that many minutes before class, PushPress removes you from the waitlist automatically. If a spot opens before then, PushPress may enrol you automatically.",
      {
        class_id: id,
        plan_id: id.optional(),
        leave_minutes_before_class: z.number().int().min(0).max(585).multipleOf(15).default(60),
      },
      (args) => member.joinWaitlist(args.class_id, args.plan_id, args.leave_minutes_before_class),
    );
    tool(
      "cancel_reservation",
      write(true, true),
      "Cancel a reservation or leave a waitlist. A late cancellation may cost a fee or session credit, so set accept_late_cancel only after the member agrees.",
      { reservation_id: id, accept_late_cancel: z.boolean().default(false) },
      (args) => member.cancelReservation(args.reservation_id, args.accept_late_cancel),
    );
    tool(
      "check_in",
      write(false, true),
      "Check in to a reserved class on the day of the class.",
      { reservation_id: id },
      ({ reservation_id }) => member.checkIn(reservation_id),
    );
    tool(
      "log_workout_score",
      write(false, false),
      "Log your score for a workout part. Each set's fields depend on the part's score_type: Weight {reps, weight}, Time {minutes, seconds}, Rounds/Reps {rounds, reps}, Completion {done}, anything else {count}. Repeating the call may log twice.",
      {
        ...partRef,
        sets: z.array(scoreSet).min(1),
        division: z.string().default("Rx"),
        comment: z.string().default(""),
      },
      ({ sets, division, comment, ...ref }) => workouts.logScore(ref, sets, division, comment),
    );

    return server;
  };
}

function explain(error: unknown): string {
  if (!(error instanceof PushPressError)) {
    console.error(error);
    return "The request failed inside pushpress-mcp. Try again, and check list_my_reservations before repeating a change.";
  }
  return error.fromServer
    ? `PushPress refused: ${error.message} Check the ids and dates with the list tools, then try again.`
    : error.message;
}
