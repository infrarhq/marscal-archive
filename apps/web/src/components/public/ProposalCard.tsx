import type { BookingCreated, PublicBooking } from "@marscal/contracts";
import { DateTime } from "luxon";
import { useId, useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "../../api";
import { useT } from "../../i18n";
import { timeFormat } from "../../lib/time";
import { Icon } from "../icons";
import { Alert, Button, buttonClass, Dialog, ErrorNote, Field, useAction, useToast } from "../ui";

/** The guest answers the times a host offers: take one, pick another or decline. */
export function ProposalCard({
  proposal: p,
  uid,
  token,
  host,
  zone,
  hour12,
  pending,
  reschedulePath,
  onAccepted,
  onChanged,
}: {
  proposal: NonNullable<PublicBooking["proposal"]>;
  uid: string;
  token: string;
  host: string;
  zone: string;
  hour12: boolean;
  /** The booking is a request that nobody has confirmed. */
  pending: boolean;
  reschedulePath: string | null;
  onAccepted: (moved: BookingCreated) => void;
  onChanged: () => void;
}) {
  const t = useT();
  const id = useId();
  const { busy, error, run } = useAction();
  const [choice, setChoice] = useState<string | null>(null);
  const [taken, setTaken] = useState(false);
  const [declining, setDeclining] = useState(false);
  const fmt = timeFormat(hour12);
  const open = p.starts.filter((s) => s.available).map((s) => s.start);
  // With a single time there is nothing to choose.
  const chosen = choice && open.includes(choice) ? choice : open.length === 1 ? open[0] : null;

  async function accept() {
    if (!chosen) return;
    setTaken(false);
    const moved = await run(async () => {
      try {
        return await api.acceptProposal(uid, { token, start: chosen });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        // Taken, answered elsewhere or withdrawn: show what is still true.
        setTaken(err.code === "slot_unavailable");
        onChanged();
        return undefined;
      }
    });
    if (moved) onAccepted(moved);
  }

  return (
    <section className="pp-offer" aria-label={t("proposals.guest.legend", { host })}>
      {p.message && (
        <div className="pp-offer-message">
          <span className="overline">{t("proposals.guest.from", { host })}</span>
          <p>{p.message}</p>
        </div>
      )}
      {taken && <Alert tone="warning">{t("proposals.guest.conflict")}</Alert>}
      <fieldset disabled={busy}>
        <legend className="overline">{t("proposals.guest.legend", { host })}</legend>
        {p.starts.map((s) => {
          const start = DateTime.fromISO(s.start, { zone });
          const end = start.plus({ minutes: p.durationMinutes });
          return (
            <label
              key={s.start}
              className={`pp-offer-time${s.start === chosen ? " selected" : ""}${s.available ? "" : " taken"}`}
            >
              <input
                type="radio"
                name={id}
                checked={s.start === chosen}
                disabled={!s.available}
                onChange={() => setChoice(s.start)}
              />
              <span className="pp-offer-day">{start.toFormat("cccc d LLLL")}</span>
              <span className="pp-offer-hours">
                {t("pp.ticket.range", { start: start.toFormat(fmt), end: end.toFormat(fmt) })}
              </span>
              {!s.available && <span className="pp-offer-taken">{t("proposals.guest.taken")}</span>}
            </label>
          );
        })}
      </fieldset>
      {open.length === 0 && !taken && <Alert tone="warning">{t("proposals.guest.allTaken")}</Alert>}
      <ErrorNote error={error} />
      <div className="pp-offer-actions">
        {open.length > 0 && (
          <Button
            variant="primary"
            size="lg"
            icon="check"
            loading={busy}
            disabled={!chosen}
            onClick={() => void accept()}
          >
            {t(busy ? "proposals.guest.accepting" : "proposals.guest.accept")}
          </Button>
        )}
        {reschedulePath && (
          <Link
            className={buttonClass({
              size: "lg",
              variant: open.length > 0 ? "secondary" : "primary",
            })}
            to={reschedulePath}
          >
            <Icon name="calendar" size={16} />
            {t("proposals.guest.another")}
          </Link>
        )}
        <Button size="lg" variant="ghost" disabled={busy} onClick={() => setDeclining(true)}>
          {t("proposals.guest.decline")}
        </Button>
      </div>
      <p className="pp-offer-until">
        {t("proposals.guest.until", {
          date: DateTime.fromISO(p.expiresAt, { zone }).toFormat(`cccc d LLLL, ${fmt}`),
          zone: zone.replaceAll("_", " "),
        })}
      </p>
      {declining && (
        <DeclineDialog
          uid={uid}
          token={token}
          host={host}
          pending={pending}
          onClose={() => setDeclining(false)}
          onDone={() => {
            setDeclining(false);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

function DeclineDialog({
  uid,
  token,
  host,
  pending,
  onClose,
  onDone,
}: {
  uid: string;
  token: string;
  host: string;
  pending: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const [message, setMessage] = useState("");

  async function decline() {
    const ok = await run(async () => {
      await api.declineProposal(uid, {
        token,
        ...(message.trim() ? { message: message.trim() } : {}),
      });
      return true;
    });
    if (ok) {
      toast(t("proposals.decline.done"), "success");
      onDone();
    }
  }

  return (
    <Dialog
      className="pp-dialog"
      title={t("proposals.decline.title")}
      description={t(`proposals.decline.text.${pending ? "pending" : "booked"}`, { host })}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("proposals.decline.back")}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void decline()}>
            {t(busy ? "proposals.decline.busy" : "proposals.decline.confirm")}
          </Button>
        </>
      }
    >
      <div className="pp-cancel">
        <Field
          label={t("proposals.decline.message")}
          optional
          labelEnd={`${message.length} / 1000`}
        >
          <textarea
            rows={3}
            maxLength={1000}
            placeholder={t("proposals.decline.placeholder")}
            value={message}
            disabled={busy}
            onChange={(e) => setMessage(e.target.value)}
          />
        </Field>
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}
