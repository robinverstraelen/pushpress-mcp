import { z } from "zod";
import { PushPressError, type PushPressApi } from "./api.js";
import { gymClock, inBatches, showTime } from "./context.js";
import * as rules from "./rules.js";
import * as wire from "./wire.js";

type ClassDetail = NonNullable<z.infer<typeof wire.ClassDetail>["getClass"]>;
type Clock = Awaited<ReturnType<typeof gymClock>>;

/** Mutation results are not used: the state is re-read instead. */
const anything = z.unknown();

export class Member {
  #writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly api: PushPressApi) {}

  /** Writes read before they act, so two at once could both pass the same check. */
  #exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(run);
    this.#writes = result.catch(() => {});
    return result;
  }

  async #profile() {
    const { userUuid, clientUuid } = await this.api.session();
    const { profile } = await this.api.query("GetProfiles", { clientUuid, userUuid }, wire.Profile);
    return { ...profile, userUuid };
  }

  async #class(classId: string): Promise<ClassDetail> {
    const { getClass } = await this.api.query("GetClass", { classId }, wire.ClassDetail);
    if (!getClass) throw new PushPressError(`No class with id ${classId}. Get ids from list_classes.`);
    return getClass;
  }

  /** My own live reservations. Linked family members' rows are left out. */
  async #reservations() {
    const { userUuid } = await this.api.session();
    const { reservations } = await this.api.query("GetUpcomingReservations", {}, wire.Reservations);
    return reservations
      .filter((r) => r.user === userUuid)
      .filter((r) => !r.isCancelled && !r.lateCancel && !rules.isCancelledStatus(r.rawStatus))
      .map((r) => ({
        reservation_id: r.uuid || r.id,
        legacy_id: r.id,
        class_id: r.calendarItemUuid,
        status: r.waitlisted ? ("waitlisted" as const) : (rules.heldStatus(r.rawStatus) ?? ("reserved" as const)),
        title: r.reservationTitle,
        type: r.calendarItem?.calendarItemType?.name ?? "",
        start: showTime(r.rawStartTime),
        end: showTime(r.rawEndTime),
        location: r.calendarItem?.location?.name ?? "",
        coach: wire.fullName(r.calendarItem?.mainCoach),
      }))
      .sort((a, b) => a.start.localeCompare(b.start));
  }

  async listReservations() {
    return { reservations: (await this.#reservations()).map(({ legacy_id, ...r }) => r) };
  }

  async #findReservation(reservationId: string) {
    const found = (await this.#reservations()).find(
      (r) => r.reservation_id === reservationId || r.legacy_id === reservationId,
    );
    if (!found)
      throw new PushPressError(
        `Reservation ${reservationId} is not among your upcoming reservations. It may already be cancelled. Call list_my_reservations.`,
      );
    return found;
  }

  async membership() {
    const [profile, { timezone }, { company }] = await Promise.all([
      this.#profile(),
      gymClock(this.api),
      this.api.session(),
    ]);
    const limit = (n: number | null) => (n === -1 ? "unlimited" : n);
    return {
      name: wire.fullName(profile),
      gym: company,
      timezone,
      plans: profile.subscriptions.map((s) => {
        const u = s.currentPeriodUsage;
        return {
          id: s.subscriptionUuid,
          name: s.planObject?.name ?? "",
          status: s.status,
          usage: u && {
            period: u.period,
            period_start: u.periodStart,
            period_end: u.periodEnd,
            limit: limit(u.limit),
            available: limit(u.available),
            checkins: u.checkins,
            reservations: u.reservations,
            late_cancels: u.lateCancels,
            waitlists: u.waitlists,
            no_shows: u.noShows,
          },
        };
      }),
      linked_accounts: profile.linkedAccounts.map(wire.fullName),
    };
  }

  async listClasses(filter: {
    from?: string;
    days: number;
    class_type?: string;
    location?: string;
    only_available?: boolean;
  }) {
    const clock = await gymClock(this.api);
    const from = filter.from ?? clock.today;
    const dates = Array.from({ length: filter.days }, (_, i) => rules.addDays(from, i));
    const [days, reservations] = await Promise.all([
      inBatches(dates, (classDate) => this.api.query("GetClasses", { classDate }, wire.Classes)),
      this.#reservations(),
    ]);
    const mine = new Map(reservations.map((r) => [r.class_id, r.status]));
    const same = (a: string, b: string | undefined) => !b || a.toLowerCase() === b.toLowerCase();
    const classes = days
      .flatMap((day) => day.classes)
      .filter((c) => same(c.classType, filter.class_type) && same(c.location?.name ?? "", filter.location))
      .map((c) => {
        const window = rules.bookingWindow(
          {
            start: rules.parseGymTime(c.startTime),
            startOffset: c.registrationStartOffset ?? 0,
            endOffset: c.registrationEndOffset ?? 0,
          },
          clock.now,
        );
        return {
          id: c.uuid,
          title: c.title,
          type: c.classType,
          start: showTime(c.startTime),
          end: showTime(c.endTime),
          coach: wire.fullName(c.mainCoach),
          location: c.location?.name ?? "",
          spots_available: c.spotsAvailable,
          capacity: c.attendanceCap,
          booking: window.state,
          ...(window.state === "not_open_yet" && { opens_at: rules.formatGymTime(window.opensAt) }),
          ...(mine.has(c.uuid) && { my_status: mine.get(c.uuid) }),
        };
      })
      .filter((c) => !filter.only_available || (rules.hasFreeSpot(c.spots_available) && c.booking !== "closed"))
      .sort((a, b) => a.start.localeCompare(b.start));
    return { timezone: clock.timezone, from, days: filter.days, classes };
  }

  async getClass(classId: string) {
    const [clock, cls, { userUuid }] = await Promise.all([gymClock(this.api), this.#class(classId), this.api.session()]);
    const window = windowOf(cls, clock);
    const mine = myRegistration(cls, userUuid);
    return {
      ...summary(cls),
      description: cls.description,
      price: cls.price,
      spots_available: cls.spotsAvailable,
      capacity: cls.attendanceCap,
      booking: window.state,
      ...(window.state === "not_open_yet" && { opens_at: rules.formatGymTime(window.opensAt) }),
      late_cancel_after: rules.formatGymTime(lateCancelOf(cls, clock).deadline),
      ...(mine && { my_status: mine.status, my_reservation_id: mine.reservationId }),
      attendees: rules.attendees(
        cls.registrations.map((r) => ({
          id: r.uuid,
          userId: r.userUuid,
          name: r.name,
          status: r.status,
          waitlistPriority: r.waitlistPriority,
        })),
        userUuid,
      ),
    };
  }

  bookClass(classId: string, planId?: string) {
    return this.#join(classId, planId, undefined);
  }

  joinWaitlist(classId: string, planId: string | undefined, leaveMinutesBeforeClass: number) {
    return this.#join(classId, planId, leaveMinutesBeforeClass);
  }

  /** Books a spot, or joins the waitlist when `waitlistMins` is given. */
  #join(classId: string, planId: string | undefined, waitlistMins: number | undefined) {
    return this.#exclusive(async () => {
      const [clock, cls, profile] = await Promise.all([gymClock(this.api), this.#class(classId), this.#profile()]);
      const held = myRegistration(cls, profile.userUuid);
      if (held)
        return {
          already: true,
          status: held.status,
          reservation_id: held.reservationId,
          class: summary(cls),
          ...(held.status === "waitlisted" &&
            waitlistMins === undefined && {
              note: "You are on the waitlist, not booked. To take a free spot, cancel the waitlist place first, then book.",
            }),
        };

      const refuse = (why: string) => new PushPressError(`Not ${waitlistMins === undefined ? "booked" : "waitlisted"}: ${why}`);
      const window = windowOf(cls, clock);
      if (window.state === "not_open_yet")
        throw refuse(`booking opens at ${rules.formatGymTime(window.opensAt)} gym time. Try again then.`);
      if (window.state === "closed")
        throw refuse(`booking closed at ${rules.formatGymTime(window.closedAt)} gym time. Pick a later class.`);
      const free = rules.hasFreeSpot(cls.spotsAvailable);
      if (waitlistMins === undefined && !free) throw refuse("the class is full. Use join_waitlist to queue for it.");
      if (waitlistMins !== undefined && free) throw refuse("the class still has free spots. Use book_class.");

      const { documents } = await this.api.query("GetDocuments", { userUuid: profile.userUuid }, wire.Documents);
      const unsigned = documents.filter((d) => d.signed === false);
      if (unsigned.length)
        throw refuse(
          `you have unsigned documents (${unsigned.map((d) => d.title).join(", ")}). Sign them in the gym's app first.`,
        );

      const classTypeId = cls.type?.uuid ?? "";
      const eligibility = rules.eligiblePlans(
        profile.subscriptions.map((s) => ({
          id: s.subscriptionUuid,
          name: s.planObject?.name ?? "",
          status: s.status,
          allowCheckins: s.planObject?.allowCheckins ?? false,
          acceptedTypeIds: s.planObject?.acceptedTypeUuids.map((t) => t.uuid) ?? [],
        })),
        classTypeId,
      );
      if (!eligibility.ok) throw refuse(`${eligibility.reason}. Ask the gym about your membership.`);
      const { plans } = eligibility;
      const plan = planId ? plans.find((p) => p.id === planId) : rules.defaultPlan(plans, classTypeId);
      if (!plan) {
        const choices = plans.map((p) => `${p.id} (${p.name})`).join(", ");
        throw refuse(
          `${planId ? `plan ${planId} cannot book this class` : "several plans can book this class"}. Call again with plan_id set to one of: ${choices}.`,
        );
      }

      const variables = {
        clientUserUuid: profile.clientUserUuid,
        calendarItemUuid: classId,
        subscriptionUuid: plan.id,
      };
      if (waitlistMins === undefined) await this.api.query("CreateReservation", variables, anything);
      else await this.api.query("JoinWaitlist", { ...variables, waitlistExpirationMins: waitlistMins }, anything);

      try {
        const after = await this.#class(classId);
        const now = myRegistration(after, profile.userUuid);
        return {
          already: false,
          status: now?.status ?? "not listed",
          ...(now
            ? { reservation_id: now.reservationId }
            : { note: "PushPress accepted the request but does not list you. Check list_my_reservations." }),
          plan: plan.name,
          class: summary(after),
        };
      } catch {
        return {
          already: false,
          status: "unconfirmed",
          note: "PushPress accepted the request but the class could not be re-read. Check list_my_reservations.",
          plan: plan.name,
          class: summary(cls),
        };
      }
    });
  }

  cancelReservation(reservationId: string, acceptLateCancel: boolean) {
    return this.#exclusive(async () => {
      const reservation = await this.#findReservation(reservationId);
      if (reservation.status === "checkedin")
        throw new PushPressError("Not cancelled: you are already checked in. Ask the gym staff to change it.");
      let late = false;
      if (reservation.status === "reserved") {
        const [clock, cls] = await Promise.all([gymClock(this.api), this.#class(reservation.class_id)]);
        const { deadline, isLate } = lateCancelOf(cls, clock);
        late = isLate;
        if (late && !acceptLateCancel)
          throw new PushPressError(
            `Not cancelled: the late-cancel deadline was ${rules.formatGymTime(deadline)} gym time. Cancelling now may result in a fee or loss of session credit. To cancel anyway, ask the member, then call again with accept_late_cancel true.`,
          );
      }
      await this.api.query(
        reservation.status === "waitlisted" ? "RemoveFromWaitlist" : "CancelReservation",
        { reservationId: reservation.reservation_id },
        anything,
      );
      const result = { reservation_id: reservation.reservation_id, late_cancel: late, title: reservation.title, start: reservation.start };
      try {
        const still = (await this.#reservations()).find((r) => r.reservation_id === reservation.reservation_id);
        return still
          ? { ...result, cancelled: false, status: still.status, note: "PushPress accepted the request but still lists the reservation." }
          : { ...result, cancelled: true };
      } catch {
        return { ...result, cancelled: "unconfirmed", note: "PushPress accepted the request. Check list_my_reservations." };
      }
    });
  }

  checkIn(reservationId: string) {
    return this.#exclusive(async () => {
      const reservation = await this.#findReservation(reservationId);
      const result = { reservation_id: reservation.reservation_id, title: reservation.title, start: reservation.start };
      if (reservation.status === "checkedin") return { ...result, already: true, status: "checkedin" };
      if (reservation.status === "waitlisted")
        throw new PushPressError("Not checked in: you are only on the waitlist for this class.");
      const [clock, cls, { userUuid }] = await Promise.all([
        gymClock(this.api),
        this.#class(reservation.class_id),
        this.api.session(),
      ]);
      const window = rules.checkInWindow(
        {
          start: rules.parseGymTime(cls.rawStartTime),
          end: rules.parseGymTime(cls.rawEndTime),
          endOffset: cls.registrationEndOffsetInMins ?? 0,
        },
        clock.now,
      );
      if (!window.open)
        throw new PushPressError(
          `Not checked in: check-in is only possible on ${window.day}, until ${rules.formatGymTime(window.closesAt)} gym time.`,
        );
      await this.api.query("CheckIn", { reservationId: reservation.reservation_id }, anything);
      try {
        const status = myRegistration(await this.#class(reservation.class_id), userUuid)?.status;
        return { ...result, already: false, status: status ?? "not listed" };
      } catch {
        return { ...result, already: false, status: "unconfirmed", note: "PushPress accepted the check-in." };
      }
    });
  }

  async listEvents(from: string, to: string) {
    const [{ events }, { userUuid }] = await Promise.all([
      this.api.query("GetEvents", { startDate: from, endDate: to }, wire.Events),
      this.api.session(),
    ]);
    return {
      events: events
        .map((e) => ({
          id: e.uuid,
          title: e.title,
          start: showTime(e.startTime),
          end: showTime(e.endTime),
          all_day: e.isAllDay,
          price: e.price,
          registered_count: e.registrations.length,
          i_am_registered: e.registrations.some((r) => r.userUuid === userUuid),
        }))
        .sort((a, b) => a.start.localeCompare(b.start)),
    };
  }

  async attendance(from: string, to: string) {
    const { userUuid, clientUuid } = await this.api.session();
    const [{ attendances }, { getAttendanceStats }] = await Promise.all([
      this.api.query("GetAttendances", { userUuid, startDate: from, endDate: to }, wire.Attendances),
      this.api.query("GetAttendanceStats", { userUuid, clientUuid }, wire.AttendanceStats),
    ]);
    return {
      attendances: attendances.map((a) => ({ start: showTime(a.startTime), title: a.title, type: a.type })),
      stats: getAttendanceStats ?? null,
    };
  }

  async appointments() {
    const { userUuid } = await this.api.session();
    const [{ types }, { history }, { counts }] = await Promise.all([
      this.api.query("AppointmentTypes", {}, wire.AppointmentTypes),
      this.api.query("AppointmentHistory", { userUuid }, wire.AppointmentHistory),
      this.api.query("AppointmentCreditCounts", { userUuid }, wire.AppointmentCredits),
    ]);
    return {
      types: types.map((t) => ({
        id: t.uuid,
        name: t.name,
        duration_minutes: t.duration === null ? null : t.duration / 60,
        credits: counts.find((c) => c.appointmentTypeUuid === t.uuid)?.count ?? 0,
      })),
      history: history.map((h) => ({
        id: h.uuid,
        type: h.type?.name ?? "",
        start: showTime(h.rawStartTime),
        end: showTime(h.rawEndTime),
        status: h.eventStatus,
        coach: wire.fullName(h.staff),
      })),
    };
  }

  async appointmentSlots(appointmentTypeId: string, date: string) {
    try {
      const { slots } = await this.api.query(
        "AppointmentTypeSchedule",
        { appointmentTypeUuid: appointmentTypeId, date: `${date}T00:00:00.000Z` },
        wire.AppointmentSlots,
      );
      return { slots: slots.map((s) => ({ start: showTime(s.rawStartTime), end: showTime(s.rawEndTime) })) };
    } catch (error) {
      if (error instanceof PushPressError && /cannot book this appointment on this date/i.test(error.message))
        return { slots: [] };
      throw error;
    }
  }
}

function summary(cls: ClassDetail) {
  return {
    id: cls.uuid,
    title: cls.title,
    type: cls.type?.name ?? "",
    start: showTime(cls.rawStartTime),
    end: showTime(cls.rawEndTime),
    coach: wire.fullName(cls.mainCoach),
    assistant_coach: wire.fullName(cls.assistantCoach),
    location: cls.location?.name ?? "",
  };
}

function windowOf(cls: ClassDetail, clock: Clock) {
  return rules.bookingWindow(
    {
      start: rules.parseGymTime(cls.rawStartTime),
      startOffset: cls.registrationStartOffsetInMins ?? 0,
      endOffset: cls.registrationEndOffsetInMins ?? 0,
    },
    clock.now,
  );
}

function lateCancelOf(cls: ClassDetail, clock: Clock) {
  return rules.lateCancel(
    { start: rules.parseGymTime(cls.rawStartTime), lateCancelOffset: cls.registrationLateCancelOffset ?? 0 },
    clock.now,
  );
}

function myRegistration(cls: ClassDetail, userUuid: string) {
  for (const r of cls.registrations) {
    const status = r.userUuid === userUuid ? rules.heldStatus(r.status) : null;
    if (status) return { status, reservationId: r.uuid };
  }
  return undefined;
}
