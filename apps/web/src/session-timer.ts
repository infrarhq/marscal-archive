import type { SessionStatus } from "@marscal/contracts";

export interface SessionWarning {
  deadline: number;
  canExtend: boolean;
}

/** Only the server can move a deadline. At each boundary check for activity in other tabs. */
export function sessionTimer(
  check: (active: boolean) => Promise<SessionStatus>,
  warn: (warning: SessionWarning | null) => void,
  expire: () => void,
) {
  let timer: ReturnType<typeof setTimeout>;
  let deadline = 0;
  let nextActivity = 0;
  let sequence = 0;
  let stopped = false;
  let canExtend = true;
  let initialRetry = true;

  function schedule(delay: number) {
    clearTimeout(timer);
    // Browsers store timeouts as signed 32 bit milliseconds.
    timer = setTimeout(() => void sync(false), Math.min(delay, 2_147_483_647));
  }

  async function sync(active: boolean) {
    const current = ++sequence;
    const start = Date.now();
    if (active) nextActivity = start + 30_000;
    try {
      const status = await check(active);
      if (stopped || current !== sequence) return;
      deadline = start + status.remainingMs;
      canExtend = status.canExtend;
      const left = deadline - Date.now();
      if (left <= 0) return expire();
      const notice = Math.min(5 * 60_000, (status.idleMinutes * 60_000) / 4);
      warn(left <= notice ? { deadline, canExtend } : null);
      schedule(left <= notice ? left : left - notice);
    } catch {
      if (stopped || current !== sequence) return;
      // A network failure cannot extend the last confirmed deadline.
      nextActivity = 0;
      if (!deadline && initialRetry) {
        initialRetry = false;
        schedule(15_000);
        return;
      }
      const left = deadline - Date.now();
      if (left <= 0) return expire();
      schedule(Math.min(left, 15_000));
      return false;
    }
  }

  void sync(false);
  return {
    activity() {
      if (canExtend && Date.now() >= nextActivity) void sync(true);
    },
    resume: () => sync(false),
    stay: () => sync(true),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
