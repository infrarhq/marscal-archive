import type { Booking } from "@marscal/contracts";
import { DateTime } from "luxon";
import { api } from "../../api";
import { useT } from "../../i18n";
import { timeFormat } from "../../lib/time";
import { useMe } from "../../session";
import { Alert, Button, ErrorNote, useAction, useToast } from "../ui";
import { booker, capitalize } from "./format";

/** In the inspector: the times on offer, or how the guest answered the last ones. */
export function ProposalNote({
  booking: b,
  onChanged,
}: {
  booking: Booking;
  onChanged: () => void;
}) {
  const t = useT();
  const me = useMe();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const p = b.proposal;
  if (!p) return null;
  const zone = me.timezone;
  const fmt = timeFormat(me.timeFormat === 12);
  const when = (iso: string) =>
    capitalize(DateTime.fromISO(iso, { zone }).toFormat(`cccc d LLLL, ${fmt}`));
  const name = booker(b)?.name ?? t("bookings.noAttendees");

  if (p.status !== "open")
    return (
      <Alert tone="neutral" title={t(`proposals.status.${p.status}`, { name })}>
        {p.reply && <span className="bk-pre">{p.reply}</span>}
        <span>
          {t(
            b.status === "pending"
              ? "proposals.status.keptRequest"
              : "proposals.status.keptBooking",
          )}
        </span>
      </Alert>
    );

  async function withdraw() {
    const ok = await run(async () => {
      await api.withdrawProposal(b.uid);
      return true;
    });
    if (ok) {
      toast(t("proposals.status.withdrawn"), "success");
      onChanged();
    }
  }

  return (
    <>
      <Alert
        title={t("proposals.status.open", { name })}
        action={
          <Button size="sm" loading={busy} onClick={() => void withdraw()}>
            {t("proposals.status.withdraw")}
          </Button>
        }
      >
        <ul className="bk-offered">
          {p.starts.map((s) => (
            <li key={s}>{when(s)}</li>
          ))}
        </ul>
        <span>{t("proposals.status.until", { date: when(p.expiresAt) })}</span>
      </Alert>
      <ErrorNote error={error} />
    </>
  );
}
