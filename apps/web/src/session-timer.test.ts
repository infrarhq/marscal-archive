import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionTimer } from "./session-timer";

const minute = 60_000;
const hour = 60 * minute;

describe("session timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function start(idleMinutes = 240) {
    const warn = vi.fn();
    const expire = vi.fn();
    const signedIn = Date.now();
    let deadline = signedIn + idleMinutes * minute;
    const limit = signedIn + 24 * hour;
    const check = vi.fn(async (active: boolean) => {
      if (Date.now() >= deadline) throw new Error("expired");
      if (active) deadline = Math.min(limit, Date.now() + idleMinutes * minute);
      return { remainingMs: deadline - Date.now(), idleMinutes, canExtend: deadline < limit };
    });
    const timer = sessionTimer(check, warn, expire);
    await vi.advanceTimersByTimeAsync(0);
    return { signedIn, limit, timer, warn, expire, check };
  }

  it("warns before idle expiry without extending the session on resume or on a timer", async () => {
    const { timer, signedIn, check, warn, expire } = await start();
    await vi.advanceTimersByTimeAsync(2 * hour);
    await timer.resume();
    expect(warn).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(2 * hour - 5 * minute);
    expect(warn).toHaveBeenLastCalledWith({ deadline: signedIn + 4 * hour, canExtend: true });
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(expire).toHaveBeenCalledOnce();
    expect(check.mock.calls.every(([active]) => !active)).toBe(true);
  });

  it("groups rapid activity, offers to stay and respects the absolute limit", async () => {
    const { timer, check, warn, expire, limit } = await start();
    for (let i = 0; i < 7; i++) {
      await vi.advanceTimersByTimeAsync(3 * hour);
      timer.activity();
      timer.activity();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(check.mock.calls.filter(([active]) => active)).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(3 * hour - 5 * minute);
    expect(warn).toHaveBeenLastCalledWith({ deadline: limit, canExtend: false });
    timer.activity();
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(expire).toHaveBeenCalledOnce();
  });

  it("notices activity in a different tab and lets the person stay at the next warning", async () => {
    const { timer, check, warn, expire } = await start();
    await vi.advanceTimersByTimeAsync(3 * hour);
    await check(true);
    await vi.advanceTimersByTimeAsync(hour);
    expect(warn).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(3 * hour - 5 * minute);
    expect(warn).toHaveBeenLastCalledWith(expect.objectContaining({ canExtend: true }));
    await timer.stay();
    expect(warn).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(expire).not.toHaveBeenCalled();
  });

  it("keeps the previous deadline offline and cancels pending work on unmount", async () => {
    const { timer, check, expire } = await start();
    check.mockRejectedValue(new Error("offline"));
    await vi.advanceTimersByTimeAsync(4 * hour);
    expect(expire).toHaveBeenCalledOnce();
    timer.stop();
    const other = await start();
    const pending = other.timer.resume();
    other.timer.stop();
    await pending;
    await vi.advanceTimersByTimeAsync(24 * hour);
    expect(other.expire).not.toHaveBeenCalled();
    expect(other.check).toHaveBeenCalledTimes(2);
  });

  it("warns for the last quarter of a short idle period, even below one minute of notice", async () => {
    const { signedIn, warn, expire } = await start(1);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(warn).toHaveBeenCalledExactlyOnceWith(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenLastCalledWith({ deadline: signedIn + minute, canExtend: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(expire).toHaveBeenCalledOnce();
  });
});
