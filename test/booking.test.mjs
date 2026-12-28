import assert from "node:assert/strict";
import { test } from "node:test";
import { klass, ME, plan, registration, setup } from "./fake.mjs";

const FUTURE = "2031-06-02T07:00";

test("each book_class refusal explains itself and sends no mutation", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(
    klass("later", "2031-04-01T07:00", { registrationStartOffset: -20160 }),
    klass("past", "2020-01-06T07:00"),
    klass("full", FUTURE, { spotsAvailable: 0 }),
    klass("open", FUTURE),
  );
  const mcp = await connect();
  const refusal = (class_id, args) => mcp.fail("book_class", { class_id, ...args });

  assert.match(await refusal("later"), /opens at 2031-03-18 07:00/);
  assert.match(await refusal("past"), /booking closed/);
  assert.match(await refusal("full"), /full.*join_waitlist/);

  fake.state.documents = [{ title: "Waiver", signed: false }];
  assert.match(await refusal("open"), /unsigned documents \(Waiver\)/);
  fake.state.documents = [{ title: "Waiver", signed: true }];

  fake.state.plans = [];
  assert.match(await refusal("open"), /no membership plan/);
  fake.state.plans = [plan("a", { status: "alert" }), plan("b", { status: "alert" })];
  assert.match(await refusal("open"), /alert status/);
  const other = { name: "Yoga only", allowCheckins: true, acceptedTypeUuids: [{ uuid: "type-yoga" }] };
  fake.state.plans = [plan("a", { planObject: other }), plan("b", { status: "paused" })];
  assert.match(await refusal("open"), /none of your plans covers this class type/);

  fake.state.plans = [plan("sub-1"), plan("sub-2")];
  assert.match(await refusal("open"), /sub-1 \(Plan sub-1\), sub-2 \(Plan sub-2\)/);
  assert.match(await refusal("open", { plan_id: "nope" }), /plan nope cannot book/);
  assert.equal(fake.calls("CreateReservation").length, 0);

  const booked = await mcp.ok("book_class", { class_id: "open", plan_id: "sub-2" });
  assert.equal(booked.status, "reserved");
  assert.deepEqual(fake.calls("CreateReservation")[0].variables, {
    clientUserUuid: "client-user-me",
    calendarItemUuid: "open",
    subscriptionUuid: "sub-2",
  });
});

test("a plan that lists the class type is used before one that covers everything", async (t) => {
  const { fake, connect } = await setup(t);
  const open = klass("open", FUTURE);
  fake.add(open);
  const listed = { name: "Monthly", allowCheckins: true, acceptedTypeUuids: [{ uuid: open.typeUuid }] };
  fake.state.plans = [plan("insurance"), plan("monthly", { planObject: listed })];
  const mcp = await connect();

  assert.equal((await mcp.ok("book_class", { class_id: "open" })).plan, "Monthly");
  assert.equal(fake.calls("CreateReservation")[0].variables.subscriptionUuid, "monthly");
});

test("booking twice, even at once, sends one mutation", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("open", FUTURE));
  const mcp = await connect();

  const both = await Promise.all([mcp.ok("book_class", { class_id: "open" }), mcp.ok("book_class", { class_id: "open" })]);
  const again = await mcp.ok("book_class", { class_id: "open" });

  assert.deepEqual(both.map((r) => r.already).sort(), [false, true]);
  assert.equal(again.already, true);
  assert.equal(again.status, "reserved");
  assert.equal(fake.calls("CreateReservation").length, 1);
});

test("a mutation that times out is reported as unknown and never retried", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("open", FUTURE));
  fake.state.hang.add("CreateReservation");
  const mcp = await connect({ PUSHPRESS_TIMEOUT_MS: "400" });

  const message = await mcp.fail("book_class", { class_id: "open" });

  assert.match(message, /outcome of CreateReservation is unknown.*list_my_reservations/);
  assert.equal(fake.calls("CreateReservation").length, 1);
});

test("join_waitlist needs a full class and passes the notice period", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("open", FUTURE), klass("full", FUTURE, { spotsAvailable: 0 }));
  const mcp = await connect();

  assert.match(await mcp.fail("join_waitlist", { class_id: "open" }), /free spots.*book_class/);
  assert.match(await mcp.fail("join_waitlist", { class_id: "full", leave_minutes_before_class: 10 }), /multiple/i);
  assert.equal((await mcp.ok("join_waitlist", { class_id: "full" })).status, "waitlisted");
  assert.equal(fake.calls("JoinWaitlist")[0].variables.waitlistExpirationMins, 60);

  const { tools } = await mcp.client.listTools();
  assert.match(tools.find((x) => x.name === "join_waitlist").description, /removes you from the waitlist automatically/);
});

test("a late cancellation needs explicit acceptance", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("c", FUTURE, { registrationLateCancelOffset: -10_000_000, registrations: [registration(ME, "Me", "reserved")] }));
  const mcp = await connect();

  assert.match(await mcp.fail("cancel_reservation", { reservation_id: `res-${ME}` }), /late-cancel deadline.*accept_late_cancel/);
  assert.equal(fake.calls("CancelReservation").length, 0);

  const done = await mcp.ok("cancel_reservation", { reservation_id: `res-${ME}`, accept_late_cancel: true });
  assert.deepEqual([done.cancelled, done.late_cancel], [true, true]);
  assert.equal(fake.calls("CancelReservation").length, 1);
});

test("leaving a waitlist uses RemoveFromWaitlist, with no late-cancel check", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("c", FUTURE, { registrationLateCancelOffset: -10_000_000, registrations: [registration(ME, "Me", "waitlisted", 0)] }));
  const mcp = await connect();

  assert.equal((await mcp.ok("cancel_reservation", { reservation_id: `res-${ME}` })).cancelled, true);
  assert.equal(fake.calls("RemoveFromWaitlist").length, 1);
  assert.equal(fake.calls("CancelReservation").length, 0);
  assert.match(await mcp.fail("cancel_reservation", { reservation_id: `res-${ME}` }), /not among your upcoming/);
});

/** The wall clock in the fake gym, `minutes` from now. */
function brussels(minutes) {
  const text = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels", dateStyle: "short", timeStyle: "short" });
  return text.format(Date.now() + minutes * 60_000).replace(" ", "T");
}

test("deadlines follow the gym clock, not the process clock", async (t) => {
  const { fake, connect } = await setup(t);
  // The server runs with TZ=Pacific/Auckland, half a day ahead of the gym.
  const mine = () => [registration(ME, "Me", "reserved")];
  fake.add(klass("soon", brussels(180), { registrations: mine() }));
  const mcp = await connect();

  assert.equal((await mcp.ok("get_class", { class_id: "soon" })).booking, "open");
  assert.equal((await mcp.ok("cancel_reservation", { reservation_id: `res-${ME}` })).late_cancel, false);
});

test("check_in works on the day only, and repeats harmlessly", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(klass("tomorrow", brussels(48 * 60), { registrations: [registration(ME, "Me", "reserved")] }));
  const mcp = await connect();
  const args = { reservation_id: `res-${ME}` };

  assert.match(await mcp.fail("check_in", args), /only possible on/);
  fake.state.classes.clear();
  fake.add(klass("now", brussels(0), { registrations: [registration(ME, "Me", "reserved")] }));
  assert.equal((await mcp.ok("check_in", args)).status, "checkedin");
  assert.equal((await mcp.ok("check_in", args)).already, true);
  assert.equal(fake.calls("CheckIn").length, 1);
  assert.match(await mcp.fail("cancel_reservation", args), /already checked in/);
});

test("the schedule shows gym times across a DST change and marks my classes", async (t) => {
  const { fake, connect } = await setup(t);
  // Brussels moves to summer time on 2031-03-30.
  fake.add(
    klass("before", "2031-03-29T07:00", { registrationStartOffset: -20160 }),
    klass("after", "2031-03-31T07:00", { registrations: [registration(ME, "Me", "reserved")] }),
    klass("full", "2031-03-31T18:00", { spotsAvailable: 0 }),
  );
  const mcp = await connect();

  const { classes } = await mcp.ok("list_classes", { from: "2031-03-29", days: 3 });
  assert.deepEqual(
    classes.map((c) => [c.id, c.start, c.booking, c.opens_at, c.my_status]),
    [
      ["before", "2031-03-29 07:00", "not_open_yet", "2031-03-15 07:00", undefined],
      ["after", "2031-03-31 07:00", "open", undefined, "reserved"],
      ["full", "2031-03-31 18:00", "open", undefined, undefined],
    ],
  );
  assert.deepEqual(fake.calls("GetClasses").map((c) => c.variables.classDate).sort(), ["2031-03-29", "2031-03-30", "2031-03-31"]);
  const open = await mcp.ok("list_classes", { from: "2031-03-31", only_available: true, class_type: "crossfit" });
  assert.deepEqual(open.classes.map((c) => c.id), ["after"]);
  assert.match(await mcp.fail("list_classes", { from: "2031-02-30" }), /from/);
});

test("the roster drops cancellations, orders the waitlist and leaks no images", async (t) => {
  const { fake, connect } = await setup(t);
  fake.add(
    klass("c", FUTURE, {
      registrations: [
        registration("u3", "Wil Second", "waitlisted", 1),
        registration("u1", "Ann Here", "checkedin"),
        registration("u4", "Cy Gone", "cancelled"),
        registration("u2", "Wes First", "waitlisted", 0),
        registration("", "Lee Late", "late cancel"),
        registration(ME, "Me Member", "reserved"),
      ],
    }),
  );
  const mcp = await connect();

  const cls = await mcp.ok("get_class", { class_id: "c" });

  assert.deepEqual(cls.attendees, [
    { name: "Ann Here", status: "checkedin", is_me: false },
    { name: "Me Member", status: "reserved", is_me: true },
    { name: "Wes First", status: "waitlisted", waitlist_position: 1, is_me: false },
    { name: "Wil Second", status: "waitlisted", waitlist_position: 2, is_me: false },
  ]);
  assert.equal(cls.late_cancel_after, "2031-06-02 06:00");
  assert.doesNotMatch(JSON.stringify(cls), /images\.example|__typename/);
});
