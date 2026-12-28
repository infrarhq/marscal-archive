import { useEffect, useRef, useState } from "react";
import { api, SIGN_IN_REQUIRED_EVENT } from "../api";
import { useT } from "../i18n";
import { type SessionWarning, sessionTimer } from "../session-timer";
import { Alert, Button, Dialog } from "./ui";

/** Mounted only on authenticated pages. Guest booking pages never report activity. */
export function SessionTimeout({
  userId,
  hour12,
  onExpire,
}: {
  userId: string;
  hour12: boolean;
  onExpire: () => void;
}) {
  const t = useT();
  const [warning, setWarning] = useState<SessionWarning | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof sessionTimer> | null>(null);
  const warned = useRef(false);
  const dismissed = useRef(false);

  useEffect(() => {
    const clock = sessionTimer(
      (active) => api.checkSession({ userId, active }),
      (notice) => {
        if (!notice) dismissed.current = false;
        setFailed(false);
        warned.current = !!notice && !dismissed.current;
        setWarning(warned.current ? notice : null);
      },
      onExpire,
    );
    timer.current = clock;
    const activity = (event: Event) => {
      if (event.isTrusted && !document.hidden && !warned.current) clock.activity();
    };
    const resume = () => {
      if (!document.hidden) void clock.resume();
    };
    const events = ["pointerdown", "keydown", "input", "wheel", "touchmove"];
    for (const event of events)
      window.addEventListener(event, activity, { capture: true, passive: true });
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener(SIGN_IN_REQUIRED_EVENT, onExpire);
    return () => {
      clock.stop();
      for (const event of events) window.removeEventListener(event, activity, true);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener(SIGN_IN_REQUIRED_EVENT, onExpire);
    };
  }, [userId, onExpire]);

  if (!warning) return null;
  const close = () => {
    warned.current = false;
    dismissed.current = true;
    setWarning(null);
  };
  const stay = async () => {
    setBusy(true);
    setFailed((await timer.current?.stay()) === false);
    setBusy(false);
  };
  const time = new Date(warning.deadline).toLocaleTimeString("en", {
    hour: "numeric",
    minute: "2-digit",
    hour12,
  });
  return (
    <Dialog
      size="sm"
      title={t("session.ending", { time })}
      description={t(warning.canExtend ? "session.idle" : "session.limit")}
      busy={busy}
      onClose={close}
      footer={
        warning.canExtend ? (
          <Button variant="primary" loading={busy} onClick={stay}>
            {t("session.stay")}
          </Button>
        ) : (
          <Button variant="primary" onClick={close}>
            {t("action.close")}
          </Button>
        )
      }
    >
      {failed && <Alert tone="danger">{t("login.error.network")}</Alert>}
    </Dialog>
  );
}
