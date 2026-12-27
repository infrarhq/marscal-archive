import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { manageToken } from "./lib/crypto.js";
import { proposalExpiry } from "./modules/bookings/proposals.js";
import {
  client,
  createHarness,
  databaseAvailable,
  type Harness,
  upcomingMonday,
} from "./test/harness.js";

describe("when an offer of new times closes", () => {
  const hour = 3_600_000;
  it("leaves the host two hours before the meeting, or half of what is left", () => {
    expect(proposalExpiry(0, 48 * hour, [72 * hour])).toBe(46 * hour);
    expect(proposalExpiry(0, 2 * hour, [72 * hour])).toBe(1 * hour);
  });
  it("never outlives its last time", () => {
    expect(proposalExpiry(0, 48 * hour, [5 * hour, 9 * hour])).toBe(9 * hour);
  });
});

describe.skipIf(!(await databaseAvailable()))("proposing new times", () => {
  let h: Harness;
  let host: ReturnType<typeof client>;
  let anon: ReturnType<typeof client>;
  const monday = upcomingMonday();
  const at = (time: string, day = 0) =>
    `${new Date(Date.parse(`${monday}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10)}T${time}:00.000Z`;
  let events = 0;
  const newEvent = async (body: Record<string, unknown> = {}) => {
    const slug = `call-${++events}`;
    const res = await host("POST", "/api/event-types", {
      slug,
      title: `Call ${events}`,
      durationMinutes: 30,
      minimumNoticeMinutes: 0,
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; title: string };
  };
  const book = async (eventTypeId: string, start: string, extra = {}) => {
    const res = await anon("POST", "/api/public/bookings", {
      eventTypeId,
      start,
      attendee: { name: "Gina Guest", email: "gina@example.com", timezone: "Europe/Rome" },
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { uid: string; manageToken: string };
  };
  type Booked = Awaited<ReturnType<typeof book>>;
  const propose = (uid: string, starts: string[], message?: string) =>
    host("POST", `/api/bookings/${uid}/proposal`, { starts, ...(message ? { message } : {}) });
  const view = async (b: Booked, token = b.manageToken) =>
    (await anon("GET", `/api/public/bookings/${b.uid}?token=${encodeURIComponent(token)}`)).body;
  const hostView = async (uid: string) => (await host("GET", `/api/bookings/${uid}`)).body;
  const answer = (b: Booked, what: "accept" | "decline", body: object, token = b.manageToken) =>
    anon("POST", `/api/public/bookings/${b.uid}/proposal/${what}`, { token, ...body });
  const mailTo = (to: string) => h.mailer.sent.filter((m) => m.to === to);
  const settle = async () => {
    await h.drain();
    h.mailer.sent.length = 0;
  };
  const icalOf = async (uid: string) =>
    (
      await h.db.query<{ ical_uid: string; ical_sequence: number }>(
        "SELECT ical_uid, ical_sequence FROM bookings WHERE uid = $1",
        [uid],
      )
    ).rows[0];

  beforeAll(async () => {
    h = await createHarness();
    host = client(
      h,
      await h.login({ subject: "host", email: "host@example.com", name: "Hilda Host" }),
    );
    anon = client(h);
  });
  // Every test starts from an empty agenda.
  beforeEach(async () => {
    await h.db.query("DELETE FROM jobs");
    await h.db.query("DELETE FROM bookings");
    h.mailer.sent.length = 0;
    h.events.length = 0;
  });
  afterAll(() => h?.close());

  it("keeps the booking until the guest accepts a time, then moves it", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    const before = await icalOf(b.uid);
    await settle();

    const range = new URLSearchParams({ start: at("08:00"), end: at("12:00") });
    const slots = (await host("GET", `/api/bookings/${b.uid}/proposal/slots?${range}`)).body.slots;
    const starts = slots.map((s: { start: string }) => s.start);
    expect(starts).not.toContain(at("09:00"));
    expect(starts).toContain(at("09:30"));

    const sent = await propose(b.uid, [at("11:00"), at("10:00", 1)], "A client visit came up");
    expect(sent.status, JSON.stringify(sent.body)).toBe(204);
    expect(h.events.at(-1)?.type).toBe("times_proposed");
    expect(await hostView(b.uid)).toMatchObject({
      status: "accepted",
      proposal: { status: "open", message: "A client visit came up", durationMinutes: 30 },
    });

    await h.drain();
    expect(mailTo("host@example.com")).toEqual([]);
    const [mail] = mailTo("gina@example.com");
    expect(mail?.subject).toBe(`New times for ${e.title}`);
    expect(mail?.ics).toBeUndefined();
    expect(mail?.text).toContain("Hilda Host proposed new times");
    expect(mail?.text).toContain("Nothing changes until you answer");
    expect(mail?.text).toContain("A client visit came up");
    // Rome is one or two hours ahead of UTC, whatever the season.
    expect(mail?.text).toMatch(/Monday \d+ \w+, 1[23]:00 to 1[23]:30; Tuesday/);

    const page = await view(b);
    expect(page.status).toBe("accepted");
    expect(page.proposal.starts).toEqual([
      { start: at("11:00"), available: true },
      { start: at("10:00", 1), available: true },
    ]);

    await settle();
    const moved = await answer(b, "accept", { start: at("11:00") });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.status).toBe("accepted");
    expect(h.events.at(-1)).toMatchObject({ type: "rescheduled", offerFor: "booking" });
    const after = await icalOf(moved.body.uid);
    expect(after?.ical_uid).toBe(before?.ical_uid);
    expect(after?.ical_sequence).toBeGreaterThan(before?.ical_sequence ?? 0);
    expect((await hostView(b.uid)).status).toBe("cancelled");
    expect(await hostView(moved.body.uid)).toMatchObject({
      startAt: expect.stringContaining("T11:00"),
      proposal: null,
    });
    expect((await view(moved.body, moved.body.manageToken)).proposal).toBeNull();

    await h.drain();
    expect(mailTo("gina@example.com").map((m) => m.subject)).toEqual([`Rescheduled: ${e.title}`]);
    expect(mailTo("host@example.com")[0]?.text).toContain("Gina Guest accepted your new time");
    expect((await answer(b, "accept", { start: at("11:00") })).status).toBe(409);
  });

  it("confirms a waiting request as soon as the guest accepts", async () => {
    const e = await newEvent({ requiresConfirmation: true });
    await host("POST", "/api/workflows", {
      name: "Welcome",
      trigger: "booked",
      action: "email_attendees",
      subject: "Prepare for {event_title}",
      body: "Hello",
      eventTypeIds: [e.id],
    });
    const b = await book(e.id, at("09:00"));
    await h.drain();
    h.mailer.sent.length = 0;
    expect((await propose(b.uid, [at("14:00")])).status).toBe(204);
    await h.drain();
    expect(mailTo("gina@example.com")[0]?.text).toContain("confirmed right away");
    expect((await hostView(b.uid)).status).toBe("pending");

    h.mailer.sent.length = 0;
    const moved = await answer(b, "accept", { start: at("14:00") });
    expect(moved.body.status).toBe("accepted");
    await h.drain();
    const subjects = mailTo("gina@example.com").map((m) => m.subject);
    expect(subjects).toContain(`Confirmed: ${e.title}`);
    expect(subjects).toContain(`Prepare for ${e.title}`);
  });

  it("leaves the booking alone when the guest declines, and lets the host try again", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    await propose(b.uid, [at("11:00")]);
    await settle();
    expect((await answer(b, "decline", { message: "I travel on Monday" })).status).toBe(204);
    expect(await hostView(b.uid)).toMatchObject({
      status: "accepted",
      startAt: expect.stringContaining("T09:00"),
      proposal: { status: "declined", reply: "I travel on Monday" },
    });
    expect((await view(b)).proposal).toBeNull();
    await h.drain();
    expect(mailTo("gina@example.com")).toEqual([]);
    const [mail] = mailTo("host@example.com");
    expect(mail?.subject).toBe(`New time declined: ${e.title}`);
    expect(mail?.text).toContain("I travel on Monday");
    expect(mail?.text).toContain("stays at the time below");
    expect((await answer(b, "decline", {})).status).toBe(409);

    // A second offer, and a third that replaces it.
    expect((await propose(b.uid, [at("13:00")])).status).toBe(204);
    expect((await propose(b.uid, [at("15:00")])).status).toBe(204);
    expect((await answer(b, "accept", { start: at("13:00") })).status).toBe(400);
    expect((await answer(b, "accept", { start: at("15:00") })).status).toBe(200);
  });

  it("tells the host when nobody answers", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    await propose(b.uid, [at("11:00")]);
    await settle();
    await h.db.query("UPDATE booking_proposals SET expires_at = now() - interval '1 minute'");
    // Closed for the guest at once, even before the job runs.
    expect((await view(b)).proposal).toBeNull();
    expect((await answer(b, "accept", { start: at("11:00") })).status).toBe(409);
    expect((await hostView(b.uid)).proposal.status).toBe("expired");
    await h.db.query("UPDATE jobs SET run_at = now() WHERE kind = 'booking.proposal_expire'");
    await h.drain();
    expect(mailTo("host@example.com").map((m) => m.subject)).toEqual([
      `No answer about the new time: ${e.title}`,
    ]);
    expect(await hostView(b.uid)).toMatchObject({ status: "accepted" });
  });

  it("does not hold the offered times and says so when one is taken", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    await propose(b.uid, [at("11:00"), at("15:00")]);
    await book(e.id, at("11:00"), {
      attendee: { name: "Other", email: "other@example.com", timezone: "UTC" },
    });
    expect((await view(b)).proposal.starts).toEqual([
      { start: at("11:00"), available: false },
      { start: at("15:00"), available: true },
    ]);
    expect(await answer(b, "accept", { start: at("11:00") })).toMatchObject({
      status: 409,
      body: { error: "slot_unavailable" },
    });
    // Nothing changed: the booking is there and the other time can still be accepted.
    expect((await hostView(b.uid)).status).toBe("accepted");
    expect((await answer(b, "accept", { start: at("15:00") })).status).toBe(200);
  });

  it("lets the guest answer or pick another time after the notice for changes has passed", async () => {
    const e = await newEvent({ minimumCancelNoticeMinutes: 60 * 24 * 30 });
    const b = await book(e.id, at("09:00"));
    const elsewhere = {
      eventTypeId: e.id,
      start: at("16:00"),
      rescheduleUid: b.uid,
      manageToken: b.manageToken,
    };
    expect((await view(b)).canChange).toBe(false);
    expect((await anon("POST", "/api/public/bookings", elsewhere)).status).toBe(403);
    await propose(b.uid, [at("11:00")]);
    expect((await view(b)).canChange).toBe(true);
    expect((await anon("POST", "/api/public/bookings", elsewhere)).status).toBe(201);
    const { rows } = await h.db.query("SELECT status FROM booking_proposals");
    expect(rows).toEqual([{ status: "withdrawn" }]);
  });

  it("offers times inside the minimum notice, which is there for guests", async () => {
    const e = await newEvent({ minimumNoticeMinutes: 60 * 24 * 14 });
    const b = await book(e.id, at("09:00", 14));
    const slots = await anon(
      "GET",
      `/api/public/slots?${new URLSearchParams({ eventTypeId: e.id, start: at("09:00"), end: at("12:00") })}`,
    );
    expect(slots.body.slots).toEqual([]);
    expect((await propose(b.uid, [at("10:00")])).status).toBe(204);
    expect((await answer(b, "accept", { start: at("10:00") })).status).toBe(200);
  });

  it("refuses what cannot be offered", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    await book(e.id, at("10:00"), {
      attendee: { name: "Other", email: "other@example.com", timezone: "UTC" },
    });
    const refused = async (starts: string[]) => (await propose(b.uid, starts)).body.error;
    expect(await refused([at("09:00")])).toBe("same_time");
    expect(await refused([at("11:00"), at("10:00")])).toBe("slot_unavailable");
    expect(await refused([at("03:00")])).toBe("slot_unavailable");
    expect((await propose(b.uid, [])).status).toBe(400);
    const four = ["11:00", "12:00", "13:00", "14:00"].map((time) => at(time));
    expect((await propose(b.uid, four)).status).toBe(400);
    expect((await hostView(b.uid)).proposal).toBeNull();

    const seated = await newEvent({ seatsPerSlot: 5 });
    const seat = await book(seated.id, at("12:00", 1));
    expect((await propose(seat.uid, [at("13:00", 1)])).body.error).toBe("proposal_not_supported");
    const weekly = await newEvent({ recurrence: { interval: "week", maxCount: 4 } });
    const series = await book(weekly.id, at("12:00", 2), { recurringCount: 2 });
    expect((await propose(series.uid, [at("13:00", 2)])).body.error).toBe("proposal_not_supported");

    const stranger = client(h, await h.login({ subject: "s", email: "stranger@example.com" }));
    const body = { starts: [at("11:00")] };
    const url = `/api/bookings/${b.uid}/proposal`;
    expect((await stranger("POST", url, body)).status).toBe(403);
    expect((await stranger("DELETE", url)).status).toBe(403);
    expect((await anon("POST", url, body)).status).toBe(401);
    const range = new URLSearchParams({ start: at("08:00"), end: at("12:00") });
    expect((await stranger("GET", `${url}/slots?${range}`)).status).toBe(403);
    await host("POST", `/api/bookings/${b.uid}/cancel`, {});
    expect((await propose(b.uid, [at("11:00")])).body.error).toBe("booking_closed");
  });

  it("closes the offer when the booking changes or the host takes it back", async () => {
    const e = await newEvent({ requiresConfirmation: true });
    const status = async () =>
      (await h.db.query("SELECT status FROM booking_proposals ORDER BY created_at DESC LIMIT 1"))
        .rows[0]?.status;
    const b = await book(e.id, at("09:00"));
    const url = `/api/bookings/${b.uid}/proposal`;
    await propose(b.uid, [at("11:00")]);
    expect((await host("DELETE", url)).status).toBe(204);
    expect((await host("DELETE", url)).status).toBe(409);
    expect((await hostView(b.uid)).proposal).toBeNull();
    // Withdrawn before the worker got to it: nobody writes to the guest about it.
    await h.drain();
    expect(mailTo("gina@example.com").map((m) => m.subject)).toEqual([`Requested: ${e.title}`]);

    await propose(b.uid, [at("11:00")]);
    await host("POST", `/api/bookings/${b.uid}/confirm`, {});
    expect(await status()).toBe("withdrawn");
    await propose(b.uid, [at("11:00")]);
    expect(await status()).toBe("open");
    await anon("POST", `/api/public/bookings/${b.uid}/cancel`, { token: b.manageToken });
    expect(await status()).toBe("withdrawn");
    expect((await answer(b, "accept", { start: at("11:00") })).status).toBe(409);
  });

  it("is only for the guest who booked", async () => {
    const e = await newEvent();
    const b = await book(e.id, at("09:00"));
    const friend = { name: "Friend", email: "friend@example.com" };
    await anon("POST", `/api/public/bookings/${b.uid}/attendees`, {
      token: b.manageToken,
      ...friend,
    });
    await propose(b.uid, [at("11:00")]);
    await h.drain();
    expect(mailTo(friend.email).map((m) => m.subject)).toEqual([`Invitation: ${e.title}`]);
    const added = (await hostView(b.uid)).attendees.find(
      (a: { email: string }) => a.email === friend.email,
    );
    const token = manageToken(h.config.encryptionKey, added.id);
    expect((await view(b, token)).proposal).toBeNull();
    expect((await answer(b, "accept", { start: at("11:00") }, token)).status).toBe(403);
    expect((await answer(b, "decline", {}, "wrong")).status).toBe(404);

    // Once the time changes they move along and get the new invite.
    h.mailer.sent.length = 0;
    const moved = await answer(b, "accept", { start: at("11:00") });
    expect((await hostView(moved.body.uid)).attendees).toHaveLength(2);
    await h.drain();
    expect(mailTo(friend.email).map((m) => m.subject)).toEqual([`Rescheduled: ${e.title}`]);
  });

  it("keeps the same person of a round robin team", async () => {
    const admin = client(
      h,
      await h.login({ subject: "root", email: "root@example.com", groups: ["marscal-admins"] }),
    );
    const cole = client(h, await h.login({ subject: "cole", email: "cole@example.com" }));
    const ids = [
      (await host("GET", "/api/me")).body.id as string,
      (await cole("GET", "/api/me")).body.id as string,
    ];
    const team = (await admin("POST", "/api/teams", { slug: "duo", name: "Duo" })).body;
    for (const id of ids)
      await admin("PUT", `/api/teams/${team.id}/members/${id}`, { role: "member" });
    const e = await admin("POST", "/api/event-types", {
      slug: "duo-call",
      title: "Duo call",
      durationMinutes: 30,
      minimumNoticeMinutes: 0,
      teamId: team.id,
      schedulingType: "round_robin",
      hosts: ids.map((userId) => ({ userId, role: "pooled" })),
    });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    const b = await book(e.body.id, at("09:00"));
    const personOf = async (uid: string) =>
      (await admin("GET", `/api/bookings/${uid}`)).body.hosts.map(
        (x: { user: { id: string } }) => x.user.id,
      );
    const [assigned] = await personOf(b.uid);
    // Only the other one is free at 11:00, so it is not a time this booking can move to.
    await h.db.query("INSERT INTO out_of_office (user_id, period) VALUES ($1, tstzrange($2, $3))", [
      assigned,
      at("11:00"),
      at("12:00"),
    ]);
    const offer = (starts: string[]) =>
      admin("POST", `/api/bookings/${b.uid}/proposal`, { starts });
    expect((await offer([at("11:00")])).body.error).toBe("slot_unavailable");
    expect((await offer([at("14:00")])).status).toBe(204);
    const moved = await answer(b, "accept", { start: at("14:00") });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await personOf(moved.body.uid)).toEqual([assigned]);
  });
});
