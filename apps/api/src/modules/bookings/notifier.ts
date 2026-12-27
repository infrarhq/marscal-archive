import type { Queryable } from "../../db/pool.js";
import { enqueue } from "../../jobs/queue.js";

/** A host's offer of new times. The booking itself does not change. */
export interface ProposalEvent {
  type: "times_proposed" | "proposal_declined" | "proposal_expired";
  bookingId: string;
  proposalId: string;
}

export type BookingChange =
  | { type: "created"; bookingId: string }
  | {
      type: "rescheduled";
      bookingId: string;
      previousBookingId: string;
      /** The guest took a time the host offered: for a booking, or for a request nobody had confirmed. */
      offerFor?: "booking" | "request";
    }
  | { type: "confirmed"; bookingId: string }
  | { type: "rejected"; bookingId: string; reason?: string }
  | { type: "cancelled"; bookingId: string; by: "attendee" | "host" | "system"; reason?: string }
  | { type: "seat_added"; bookingId: string; attendeeId: string }
  | { type: "seat_cancelled"; bookingId: string; attendeeId: string; reason?: string }
  | { type: "reschedule_requested"; bookingId: string; reason?: string }
  | { type: "attendee_added"; bookingId: string; attendeeId: string; by: "host" | "attendee" }
  | {
      type: "attendee_removed";
      bookingId: string;
      attendeeId: string;
      /** `self`: the added person left through their own link. */
      by: "host" | "attendee" | "self";
    };

export type BookingEvent = BookingChange | ProposalEvent;

/**
 * Side effects of a booking change. `notify` runs inside the booking's
 * transaction, so the event is committed atomically with the change
 * (transactional outbox) and fanned out later by the job worker.
 */
export interface Notifier {
  notify(q: Queryable, event: BookingEvent): Promise<void>;
}

export class OutboxNotifier implements Notifier {
  async notify(q: Queryable, event: BookingEvent): Promise<void> {
    await enqueue(q, "booking.event", event);
  }
}
