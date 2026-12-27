import { MINUTE } from "@marscal/core";
import type { Queryable } from "../../db/pool.js";
import type { Notifier } from "./notifier.js";

/** Times a host offered for a booking, while the guest can still take one. */
export interface OpenProposal {
  id: string;
  booking_id: string;
  event_type_id: string | null;
  starts: Date[];
  duration_minutes: number;
  message: string;
  expires_at: Date;
}

const CLOSES_BEFORE_MEETING = 120 * MINUTE;

/**
 * An offer closes two hours before the meeting it would replace, so the host still has time to
 * decide, or halfway there when less is left. It never outlives its own last time.
 */
export function proposalExpiry(now: number, currentStart: number, starts: number[]): number {
  const left = currentStart - now;
  return Math.min(currentStart - Math.min(CLOSES_BEFORE_MEETING, left / 2), Math.max(...starts));
}

/** The open offer of a booking. Inside a transaction, `lock` keeps it from closing meanwhile. */
export async function openProposal(
  q: Queryable,
  bookingId: string,
  lock = false,
): Promise<OpenProposal | undefined> {
  const { rows } = await q.query<OpenProposal>(
    `SELECT p.id, p.booking_id, b.event_type_id, p.starts, p.duration_minutes, p.message, p.expires_at
       FROM booking_proposals p JOIN bookings b ON b.id = p.booking_id
      WHERE p.booking_id = $1 AND p.status = 'open' AND p.expires_at > now()
        AND b.status IN ('pending', 'accepted') ${lock ? "FOR UPDATE OF p" : ""}`,
    [bookingId],
  );
  return rows[0];
}

export async function closeProposal(
  q: Queryable,
  id: string,
  status: "accepted" | "declined",
  reply = "",
): Promise<void> {
  await q.query(
    "UPDATE booking_proposals SET status = $2, reply = $3, closed_at = now() WHERE id = $1",
    [id, status, reply],
  );
}

/** Takes back whatever is still offered, because the booking changed or the host decided so. */
export async function withdrawProposal(q: Queryable, bookingId: string): Promise<boolean> {
  const { rowCount } = await q.query(
    `UPDATE booking_proposals SET status = 'withdrawn', closed_at = now()
      WHERE booking_id = $1 AND status = 'open'`,
    [bookingId],
  );
  return !!rowCount;
}

/** Job handler: nobody answered in time. The booking stays as it is and the host hears about it. */
export async function expireProposal(
  q: Queryable,
  notifier: Notifier,
  proposalId: string,
): Promise<void> {
  const { rows } = await q.query<{ booking_id: string }>(
    `UPDATE booking_proposals SET status = 'expired', closed_at = now()
      WHERE id = $1 AND status = 'open' RETURNING booking_id`,
    [proposalId],
  );
  if (rows[0])
    await notifier.notify(q, {
      type: "proposal_expired",
      bookingId: rows[0].booking_id,
      proposalId,
    });
}
