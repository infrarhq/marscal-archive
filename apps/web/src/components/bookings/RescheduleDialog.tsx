import { type Booking, MAX_PROPOSED_TIMES } from "@marscal/contracts";
import { DateTime } from "luxon";
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import { ApiError, api } from "../../api";
import { plural, useT } from "../../i18n";
import { timeFormat } from "../../lib/time";
import { useMe } from "../../session";
import { MonthCalendar } from "../public/MonthCalendar";
import { monthStart, type Slot, useSlotsByMonth } from "../public/useMonthSlots";
import {
  Button,
  ConsequenceList,
  Dialog,
  ErrorNote,
  Field,
  IconButton,
  Segmented,
  Skeleton,
  useAction,
  useToast,
} from "../ui";
import { BookingSummary } from "./BookingDialogs";
import { activeAttendees, booker, canPropose, capitalize, guestList } from "./format";
import "../public/public.css";

type Mode = "propose" | "guest";
const MAX_MESSAGE = 1000;

/**
 * A new time for a booking. The host offers times and the booking stays until the guest takes
 * one, or cancels it and lets the guest start again from the booking page.
 */
export function RescheduleDialog({
  booking,
  onClose,
  onDone,
}: {
  booking: Booking;
  onClose: () => void;
  /** `closed` when the booking was cancelled, so it leaves the list. */
  onDone: (closed: boolean) => void;
}) {
  const t = useT();
  const toast = useToast();
  const { busy, error, run, setError } = useAction();
  const proposable = canPropose(booking);
  const request = booking.status === "pending";
  const [mode, setMode] = useState<Mode>(proposable ? "propose" : "guest");
  const [starts, setStarts] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const people = activeAttendees(booking);
  const name = booker(booking)?.name ?? t("bookings.noAttendees");
  const names =
    people.length > 0
      ? guestList(
          t,
          people.map((a) => a.name),
        )
      : t("bookings.noAttendees");
  const proposing = mode === "propose";

  async function submit() {
    if (proposing && starts.length === 0) return;
    const text = message.trim() || undefined;
    const ok = await run(async () => {
      try {
        if (proposing) await api.proposeTimes(booking.uid, { starts, message: text });
        else await api.bookingAction(booking.uid, "request-reschedule", text);
      } catch (err) {
        // Somebody booked one of them: read the calendar again.
        if (err instanceof ApiError && err.code === "slot_unavailable") setAttempt((n) => n + 1);
        throw err;
      }
      return true;
    });
    if (!ok) return;
    toast(
      proposing ? t("proposals.sent", { name }) : t("bookings.toast.rescheduleRequested"),
      "success",
    );
    onDone(!proposing);
  }

  return (
    <Dialog
      size={proposing ? "lg" : "md"}
      title={t(proposing ? "proposals.title" : "bookings.reschedule.title")}
      description={
        proposing
          ? t(request ? "proposals.description.request" : "proposals.description.booking", { name })
          : t("bookings.reschedule.description", {
              title: booking.eventTypeTitle ?? booking.title,
              names,
            })
      }
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t(proposing ? "proposals.keep" : "bookings.keep")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={proposing && starts.length === 0}
            onClick={() => void submit()}
          >
            {proposing
              ? t(busy ? "proposals.sending" : "proposals.send")
              : t(busy ? "bookings.reschedule.busy" : "bookings.reschedule.confirm")}
          </Button>
        </>
      }
    >
      <form
        className="bk-dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {/* A request is accepted, moved or rejected: it is never cancelled to start again. */}
        {proposable && !request && (
          <Segmented
            className="bk-reschedule-mode"
            label={t("proposals.mode")}
            value={mode}
            onChange={(next) => {
              setError(undefined);
              setMode(next);
            }}
            options={[
              { value: "propose", label: t("proposals.mode.propose") },
              { value: "guest", label: t("proposals.mode.guest") },
            ]}
          />
        )}
        <BookingSummary booking={booking} />
        {proposing ? (
          <TimesPicker booking={booking} attempt={attempt} starts={starts} onChange={setStarts} />
        ) : (
          <ConsequenceList
            items={[
              { icon: "calendar", text: t("bookings.reschedule.released") },
              {
                icon: "mail",
                text:
                  people.length > 0
                    ? plural(t, "bookings.notify.reschedule", people.length, { names })
                    : t("bookings.notify.none"),
              },
              { icon: "info", text: t("bookings.reschedule.final") },
            ]}
          />
        )}
        <Field
          label={t(proposing ? "proposals.message" : "bookings.reschedule.label")}
          optional
          hint={t(proposing ? "proposals.messageHint" : "bookings.reschedule.hint")}
          labelEnd={
            <span className="figure-s">
              {t("bookings.counter", { count: message.length, max: MAX_MESSAGE })}
            </span>
          }
        >
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={MAX_MESSAGE}
            rows={proposing ? 2 : 3}
          />
        </Field>
        <ErrorNote error={error} />
      </form>
    </Dialog>
  );
}

/** The host's own open times: a month, the times of one day and up to three choices. */
function TimesPicker({
  booking,
  attempt,
  starts,
  onChange,
}: {
  booking: Booking;
  /** Another number reads the open times again. */
  attempt: number;
  starts: string[];
  onChange: (starts: string[]) => void;
}) {
  const t = useT();
  const me = useMe();
  const zone = me.timezone;
  const fmt = timeFormat(me.timeFormat === 12);
  const guest = booker(booking);
  const nowMonth = DateTime.now().setZone(zone).toFormat("yyyy-MM");
  const [monthKey, setMonthKey] = useState(() =>
    DateTime.fromISO(booking.startAt, { zone }).toFormat("yyyy-MM"),
  );
  const [picked, setPicked] = useState<string | null>(null);
  const month = useMemo(() => monthStart(monthKey, zone), [monthKey, zone]);
  const load = useCallback(
    (start: string, end: string) => api.proposalSlots(booking.uid, start, end),
    [booking.uid],
  );
  const { slots, error, refresh } = useSlotsByMonth(
    `${booking.uid}|${attempt}`,
    load,
    monthKey,
    zone,
  );
  const byDay = useMemo(() => {
    const days = new Map<string, Slot[]>();
    for (const s of slots ?? []) {
      const day = DateTime.fromISO(s.start, { zone }).toISODate() ?? "";
      days.set(day, [...(days.get(day) ?? []), s]);
    }
    return days;
  }, [slots, zone]);
  const available = useMemo(() => new Set(byDay.keys()), [byDay]);
  // Until the host picks a day: the one of the meeting, or the next with open times.
  const current = DateTime.fromISO(booking.startAt, { zone }).toISODate() ?? "";
  const days = [...available];
  const day =
    picked && available.has(picked) ? picked : (days.find((d) => d >= current) ?? days[0] ?? null);
  const times = day ? (byDay.get(day) ?? []) : [];
  const full = starts.length >= MAX_PROPOSED_TIMES;
  const goMonth = (delta: number) => {
    setPicked(null);
    setMonthKey(month.plus({ months: delta }).toFormat("yyyy-MM"));
  };

  // A chosen time that somebody booked meanwhile is not a choice any more.
  const dropTaken = useEffectEvent((open: Slot[]) => {
    const free = new Set(open.map((s) => s.start));
    const left = starts.filter(
      (s) => DateTime.fromISO(s, { zone }).toFormat("yyyy-MM") !== monthKey || free.has(s),
    );
    if (left.length < starts.length) onChange(left);
  });
  useEffect(() => {
    if (slots) dropTaken(slots);
  }, [slots]);

  const label = (iso: string) => {
    const at = DateTime.fromISO(iso, { zone });
    return `${capitalize(at.toFormat("ccc d LLL"))}, ${at.toFormat(fmt)}`;
  };
  const theirs = (iso: string) =>
    guest && guest.timezone !== zone
      ? t("proposals.theirZone", {
          time: DateTime.fromISO(iso, { zone: guest.timezone }).toFormat(`ccc ${fmt}`),
          name: guest.name,
        })
      : null;

  return (
    <div className="bk-picker">
      <div className="bk-picker-grid">
        <MonthCalendar
          month={month}
          available={available}
          selected={day}
          loading={slots === undefined && !error}
          canGoPrev={monthKey > nowMonth}
          onSelect={setPicked}
          onPrev={() => goMonth(-1)}
          onNext={() => goMonth(1)}
        />
        <div className="bk-picker-times" aria-live="polite">
          {error ? (
            <ErrorNote error={error} onRetry={refresh} />
          ) : slots === undefined ? (
            [0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height={36} radius={8} />)
          ) : !day ? (
            <p className="muted small">{t("proposals.noTimes")}</p>
          ) : (
            <>
              <h3 className="strong">
                {capitalize(DateTime.fromISO(day, { zone }).toFormat("cccc d"))}
              </h3>
              {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of time buttons */}
              <div
                className="bk-picker-slots"
                role="group"
                aria-label={t("proposals.times", {
                  date: DateTime.fromISO(day, { zone }).toFormat("cccc d LLLL"),
                })}
              >
                {times.map((s) => {
                  const chosen = starts.includes(s.start);
                  return (
                    <button
                      key={s.start}
                      type="button"
                      className={`pub-slot${chosen ? " selected" : ""}`}
                      aria-pressed={chosen}
                      disabled={full && !chosen}
                      onClick={() =>
                        onChange(
                          chosen
                            ? starts.filter((x) => x !== s.start)
                            : [...starts, s.start].sort((a, b) => Date.parse(a) - Date.parse(b)),
                        )
                      }
                    >
                      <span className="pub-slot-time">
                        {DateTime.fromISO(s.start, { zone }).toFormat(fmt)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="bk-picked">
        <span className="bk-picked-head">
          <span className="small strong">{t("proposals.selected")}</span>
          <span className="figure-s muted">
            {t("bookings.counter", { count: starts.length, max: MAX_PROPOSED_TIMES })}
          </span>
        </span>
        {starts.length === 0 ? (
          <span className="small muted">
            {t("proposals.selectedNone", { max: MAX_PROPOSED_TIMES })}
          </span>
        ) : (
          <ul>
            {starts.map((s) => (
              <li key={s}>
                <span>
                  <span className="figure">{label(s)}</span>
                  {theirs(s) && <span className="caption muted">{theirs(s)}</span>}
                </span>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon="x"
                  label={t("proposals.remove", { time: label(s) })}
                  onClick={() => onChange(starts.filter((x) => x !== s))}
                />
              </li>
            ))}
          </ul>
        )}
        <p className="small muted">
          {t("proposals.note", { name: guest?.name ?? t("bookings.noAttendees") })}
        </p>
      </div>
    </div>
  );
}
