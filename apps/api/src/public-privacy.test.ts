import type { BookingCreated, CompanyDetails } from "@marscal/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  client,
  createHarness,
  databaseAvailable,
  type Harness,
  upcomingMonday,
} from "./test/harness.js";

const company: CompanyDetails = {
  legalName: "Private Invoicing Limited",
  billingEmail: "invoices@example.test",
  vatId: "VAT50431987",
  taxId: "TAX82913570",
  addressLine1: "91 Invoice Lane",
  addressLine2: "Office 987",
  postalCode: "PC43915",
  city: "Invoiceville",
  region: "Billing District",
  countryCode: "NZ",
  recipientCode: "RCP8796",
  certifiedEmail: "certified@example.test",
};
const hostEmail = "organiser@example.test";
const guests = [
  { name: "First Visitor", email: "first@example.test", timezone: "UTC" },
  { name: "Second Visitor", email: "second@example.test", timezone: "UTC" },
] as const;

function expectPrivateDetailsOmitted(body: unknown) {
  const json = JSON.stringify(body);
  for (const [field, value] of Object.entries(company)) {
    expect(json).not.toContain(`"${field}":`);
    // A two letter country code can also occur inside a random identifier.
    expect(json).not.toContain(field === "countryCode" ? JSON.stringify(value) : value);
  }
  expect(json).not.toContain(hostEmail);
}

describe.skipIf(!(await databaseAvailable()))("public booking privacy", () => {
  let h: Harness;
  let guest: ReturnType<typeof client>;
  let workshopId: string;
  const reservations: BookingCreated[] = [];

  beforeAll(async () => {
    h = await createHarness({ rateLimit: true });
    guest = client(h);
    const admin = client(
      h,
      await h.login({
        subject: "organiser",
        email: hostEmail,
        name: "Organiser",
        groups: ["marscal-admins"],
      }),
    );
    const saved = await admin("PUT", "/api/company", { ...company, revision: 0 });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject(company);
    const brand = await admin("PUT", "/api/organisation", {
      name: "Public Studio",
      slug: "studio",
      revision: 0,
    });
    expect(brand.status).toBe(200);
    const workshop = await admin("POST", "/api/event-types", {
      title: "Workshop",
      slug: "workshop",
      durationMinutes: 30,
      seatsPerSlot: 3,
    });
    expect(workshop.status).toBe(201);
    workshopId = workshop.body.id;
    expect(workshop.body.seatsShowAttendees).toBe(false);
    const team = await admin("POST", "/api/teams", { name: "Sales", slug: "sales" });
    expect(team.status).toBe(201);
    const teamEvent = await admin("POST", "/api/event-types", {
      title: "Demo",
      slug: "demo",
      durationMinutes: 30,
      teamId: team.body.id,
      schedulingType: "collective",
      hosts: [{ userId: (await admin("GET", "/api/me")).body.id, role: "fixed" }],
    });
    expect(teamEvent.status).toBe(201);
    const form = await admin("POST", "/api/routing-forms", {
      slug: "contact",
      name: "Contact",
      fields: [],
      routes: [],
      fallback: { type: "event_type", eventTypeId: workshop.body.id },
    });
    expect(form.status).toBe(201);
    for (const attendee of guests) {
      const booked = await guest("POST", "/api/public/bookings", {
        eventTypeId: workshop.body.id,
        start: `${upcomingMonday()}T10:00:00Z`,
        attendee,
      });
      expect(booked.status).toBe(201);
      expect(Number(booked.headers["x-ratelimit-limit"])).toBe(10);
      reservations.push(booked.body);
    }
    expect(reservations[0]?.uid).toBe(reservations[1]?.uid);
  });
  afterAll(() => h?.close());

  it("reports separate request limits for availability, booking details and form submissions", async () => {
    const day = upcomingMonday();
    const range = new URLSearchParams({
      eventTypeId: workshopId,
      start: `${day}T08:00:00Z`,
      end: `${day}T18:00:00Z`,
    });
    const slots = await guest("GET", `/api/public/slots?${range}`);
    expect(slots.status).toBe(200);
    expect(Number(slots.headers["x-ratelimit-limit"])).toBe(120);
    const booking = reservations[0];
    expect.assert(booking);
    const details = await guest(
      "GET",
      `/api/public/bookings/${booking.uid}?token=${booking.manageToken}`,
    );
    expect(details.status).toBe(200);
    expect(Number(details.headers["x-ratelimit-limit"])).toBe(60);
    const form = await guest("POST", "/api/public/forms/contact", { responses: {} });
    expect(form.status).toBe(200);
    expect(Number(form.headers["x-ratelimit-limit"])).toBe(20);
  });

  it("keeps invoicing details out of the company audit entry", async () => {
    const { rows } = await h.db.query("SELECT * FROM audit_log WHERE action = 'company.update'");
    expect(rows).toMatchObject([{ target_type: "company", data: {} }]);
    expectPrivateDetailsOmitted(rows);
  });

  const publicPages = [
    "users/organiser",
    "users/organiser/workshop",
    "teams/sales",
    "teams/sales/demo",
    "forms/contact",
  ];

  it("allows 120 public page reads per minute independently per IP and route", async () => {
    for (const path of publicPages) {
      const read = (remoteAddress: string) =>
        h.app.inject({ method: "GET", url: `/api/public/${path}`, remoteAddress });
      const first = await read("192.0.2.1");
      expect(first.statusCode, path).toBe(200);
      expect(Number(first.headers["x-ratelimit-limit"]), path).toBe(120);
      expect(Number(first.headers["x-ratelimit-reset"]), path).toBe(60);
      expect(Number(first.headers["x-ratelimit-remaining"]), path).toBe(119);
      const second = await read("192.0.2.1");
      expect(Number(second.headers["x-ratelimit-remaining"]), path).toBe(118);
      const other = await read("192.0.2.2");
      expect(Number(other.headers["x-ratelimit-remaining"]), path).toBe(119);
    }
  });

  it("shows public branding without private company, host or guest details on profiles, events and forms", async () => {
    for (const path of publicPages) {
      const page = await guest("GET", `/api/public/${path}`);
      expect(page.status, path).toBe(200);
      expect(page.body.organizationName, path).toBe("Public Studio");
      expectPrivateDetailsOmitted(page.body);
      for (const attendee of guests) {
        expect(JSON.stringify(page.body)).not.toContain(attendee.name);
        expect(JSON.stringify(page.body)).not.toContain(attendee.email);
      }
    }
    const redirect = await guest("POST", "/api/public/forms/contact", { responses: {} });
    expect(redirect.status).toBe(200);
    expect(redirect.body).toEqual({ type: "redirect", url: "/studio/organiser/workshop" });
  });

  it("shows only the current guest's details by default when two people share a booking", async () => {
    for (const [index, reservation] of reservations.entries()) {
      const page = await guest(
        "GET",
        `/api/public/bookings/${reservation.uid}?token=${reservation.manageToken}`,
      );
      expect(page.status).toBe(200);
      expect(page.body).toMatchObject({
        organizationName: "Public Studio",
        hosts: [{ name: "Organiser" }],
        attendee: guests[index],
        otherAttendees: [],
      });
      const other = index === 0 ? guests[1] : guests[0];
      for (const body of [reservation, page.body]) {
        expectPrivateDetailsOmitted(body);
        expect(JSON.stringify(body)).not.toContain(other.name);
        expect(JSON.stringify(body)).not.toContain(other.email);
      }
    }
  });
});
