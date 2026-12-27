-- Times a host offers for a booking that exists already. The booking keeps its own time until
-- the guest takes one of them, so a booking has at most one open offer.
CREATE TABLE booking_proposals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id        uuid NOT NULL REFERENCES bookings ON DELETE CASCADE,
  proposed_by       uuid REFERENCES users ON DELETE SET NULL,
  starts            timestamptz[] NOT NULL CHECK (cardinality(starts) BETWEEN 1 AND 3),
  duration_minutes  integer NOT NULL CHECK (duration_minutes > 0),
  message           text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open', 'accepted', 'declined', 'expired', 'withdrawn')),
  -- What the guest wrote when declining.
  reply             text NOT NULL DEFAULT '',
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  closed_at         timestamptz,
  CONSTRAINT booking_proposals_closed CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX booking_proposals_open ON booking_proposals (booking_id) WHERE status = 'open';
CREATE INDEX booking_proposals_booking ON booking_proposals (booking_id, created_at DESC);
