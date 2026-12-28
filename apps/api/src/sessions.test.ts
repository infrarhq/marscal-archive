import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkSession, createSession } from "./auth/sessions.js";
import { sha256 } from "./lib/crypto.js";
import { client, createHarness, databaseAvailable, type Harness } from "./test/harness.js";

describe.skipIf(!(await databaseAvailable()))("browser session deadlines", () => {
  let h: Harness;
  let token: string;
  let request: ReturnType<typeof client>;
  let userId: string;
  const url = "/api/auth/session";
  const check = (active: boolean) => request("POST", url, { active, userId });
  const deadlines = async () =>
    (
      await h.db.query(
        "SELECT created_at, expires_at, absolute_expires_at FROM sessions WHERE token_hash = $1",
        [sha256(token)],
      )
    ).rows[0];
  // Move all three timestamps together, as if time had passed since sign in.
  const advance = async (hours: number) => {
    await h.db.query(
      `UPDATE sessions SET created_at = created_at - make_interval(hours => $2),
         expires_at = expires_at - make_interval(hours => $2),
         absolute_expires_at = absolute_expires_at - make_interval(hours => $2)
       WHERE token_hash = $1`,
      [sha256(token), hours],
    );
  };
  beforeAll(async () => {
    h = await createHarness();
  });
  beforeEach(async () => {
    token = await h.login({ subject: "host", email: "host@example.test" });
    request = client(h, token);
    userId = (await request("GET", "/api/me")).body.id;
  });
  afterAll(() => h?.close());

  it("keeps a two hour meeting, but background reads do not extend the session", async () => {
    const start = await deadlines();
    expect(start.expires_at - start.created_at).toBe(4 * 3_600_000);
    expect(start.absolute_expires_at - start.created_at).toBe(24 * 3_600_000);
    await advance(2);
    const before = await deadlines();
    expect((await request("GET", "/api/me")).status).toBe(200);
    expect((await check(false)).body).toMatchObject({ canExtend: true });
    expect(await deadlines()).toEqual(before);
    await advance(2);
    expect((await request("GET", "/api/me")).status).toBe(401);
    expect((await check(true)).status).toBe(401);
    expect(await checkSession(h.db, token, 240, true)).toBeUndefined();
  });

  it("renews on activity but requires sign in after 24 hours even with regular use", async () => {
    for (let elapsed = 3; elapsed <= 21; elapsed += 3) {
      await advance(3);
      const before = await deadlines();
      const result = await check(true);
      expect(result.status).toBe(200);
      expect(result.body.canExtend).toBe(elapsed < 21);
      const after = await deadlines();
      expect(after.absolute_expires_at).toEqual(before.absolute_expires_at);
      expect(after.expires_at.getTime()).toBeGreaterThan(before.expires_at.getTime());
    }
    const last = await deadlines();
    expect(last.expires_at).toEqual(last.absolute_expires_at);
    await advance(3);
    expect((await check(true)).status).toBe(401);
    expect((await request("GET", "/api/me")).status).toBe(401);
  });

  it("honours a shorter absolute limit from the first request", async () => {
    const short = await createSession(h.db, userId, {
      sessionIdleMinutes: 120,
      sessionTtlHours: 1,
    });
    const status = await client(h, short)("POST", url, { active: true, userId });
    expect(status.body.canExtend).toBe(false);
    expect(status.body.remainingMs).toBeLessThanOrEqual(3_600_000);
  });

  it("only accepts browser sessions with a fixed limit after an upgrade", async () => {
    const legacy = randomUUID();
    await h.db.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '14 days')",
      [userId, sha256(legacy)],
    );
    expect((await client(h, legacy)("GET", "/api/me")).status).toBe(401);
    expect(await checkSession(h.db, legacy, 240, true)).toBeUndefined();
  });

  it("only accepts the current browser account and never takes time from the client", async () => {
    await advance(2);
    const before = await deadlines();
    const { key } = (await request("POST", "/api/api-keys", { name: "script" })).body;
    expect((await client(h, key)("POST", url, { userId, active: true })).status).toBe(401);
    expect((await request("POST", url, { userId: randomUUID(), active: true })).status).toBe(401);
    expect((await request("POST", url, { userId, active: true, remainingMs: 42 })).status).toBe(
      400,
    );
    expect(await deadlines()).toEqual(before);
    await advance(2);
    expect((await client(h, key)("GET", "/api/me")).status).toBe(200);
  });
});
