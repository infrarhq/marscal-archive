import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueWebhooks } from "./automation/webhooks.js";
import { enqueue, JobWorker } from "./jobs/queue.js";
import * as transport from "./lib/public-fetch.js";
import { client, createHarness, databaseAvailable, type Harness } from "./test/harness.js";

describe.skipIf(!(await databaseAvailable()))("background job recovery", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await h?.close();
  });

  it("retries a webhook after a temporary failure and records both deliveries", async () => {
    const send = vi
      .fn<ReturnType<typeof transport.publicFetch>>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.spyOn(transport, "publicFetch").mockReturnValue(send);
    const host = client(h, await h.login({ subject: "host", email: "host@example.test" }));
    const hook = await host("POST", "/api/webhooks", {
      url: "https://receiver.example.test/events",
      events: ["booking.created"],
    });
    expect(hook.status).toBe(201);
    const userId = (await host("GET", "/api/me")).body.id;
    await enqueueWebhooks(
      h.db,
      "booking.created",
      { userIds: [userId], teamId: null },
      { uid: "sample" },
    );

    await h.drain();
    expect(send).toHaveBeenCalledOnce();
    const { rows } = await h.db.query(
      `SELECT id, attempts, run_at > now() AS deferred, done_at, failed_at, locked_until
         FROM jobs WHERE kind = 'webhook.deliver' AND payload->>'webhookId' = $1`,
      [hook.body.id],
    );
    expect(rows).toMatchObject([
      { attempts: 1, deferred: true, done_at: null, failed_at: null, locked_until: null },
    ]);
    // Advance the scheduled retry without waiting for the backoff.
    await h.db.query("UPDATE jobs SET run_at = now() WHERE id = $1", [rows[0].id]);
    await h.drain();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[1]?.body).toEqual(send.mock.calls[0]?.[1]?.body);
    const log = await host("GET", `/api/webhooks/${hook.body.id}/deliveries`);
    expect(log.body).toMatchObject([
      { event: "booking.created", success: true, statusCode: 204, error: null },
      { event: "booking.created", success: false, statusCode: 503, error: "HTTP 503" },
    ]);
    const result = await h.db.query(
      "SELECT attempts, done_at IS NOT NULL AS done, failed_at, last_error, locked_until FROM jobs WHERE id = $1",
      [rows[0].id],
    );
    expect(result.rows).toEqual([
      { attempts: 2, done: true, failed_at: null, last_error: null, locked_until: null },
    ]);
  });

  it("lets one worker recover an interrupted job only after its lease expires", async () => {
    const kind = "test.recover";
    const payload = { reference: "sample" };
    await enqueue(h.db, kind, payload);
    // A worker claimed this row and stopped before recording a result.
    await h.db.query(
      "UPDATE jobs SET attempts = 1, locked_until = now() + interval '5 minutes' WHERE kind = $1",
      [kind],
    );
    const run = vi.fn(async () => {});
    const workers = [h.app.marscal.worker, new JobWorker(h.db, h.app.log)];
    for (const worker of workers) worker.register(kind, run);
    const poll = () => Promise.all(workers.map((worker) => worker.runOnce()));
    expect(await poll()).toEqual([0, 0]);
    expect(run).not.toHaveBeenCalled();

    await h.db.query("UPDATE jobs SET locked_until = now() - interval '1 second' WHERE kind = $1", [
      kind,
    ]);
    expect((await poll()).sort()).toEqual([0, 1]);
    expect(await poll()).toEqual([0, 0]);
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(payload, expect.objectContaining({ attempt: 2 }));
    const result = await h.db.query(
      "SELECT attempts, done_at IS NOT NULL AS done, failed_at, locked_until FROM jobs WHERE kind = $1",
      [kind],
    );
    expect(result.rows).toEqual([{ attempts: 2, done: true, failed_at: null, locked_until: null }]);
  });
});
