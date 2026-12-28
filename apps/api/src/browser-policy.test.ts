import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, databaseAvailable, type Harness } from "./test/harness.js";

describe.skipIf(!(await databaseAvailable()))("browser policy for booking pages", () => {
  const embedOrigins = ["https://portal.example.test", "https://events.example.test"];
  const index = "<!doctype html><title>Marscal fixture</title>";
  let webDist: string;
  let h: Harness;

  beforeAll(async () => {
    webDist = await mkdtemp(join(tmpdir(), "marscal-browser-policy-"));
    await writeFile(join(webDist, "index.html"), index);
    h = await createHarness({ config: { webDist, embedOrigins } });
  });

  afterAll(async () => {
    await h?.close();
    if (webDist) await rm(webDist, { recursive: true, force: true });
  });

  it.each([
    { path: "/app/bookings", ancestors: ["'self'"], resources: "same-site" },
    {
      path: "/embed/owner/intro",
      ancestors: ["'self'", ...embedOrigins],
      resources: "cross-origin",
    },
  ])(
    "sets script, framing and resource policies for $path",
    async ({ path, ancestors, resources }) => {
      const response = await h.app.inject(path);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(index);
      const directives = String(response.headers["content-security-policy"])
        .split(";")
        .map((directive) => directive.trim().split(/\s+/));
      const sources = (name: string) => directives.find(([key]) => key === name)?.slice(1);
      expect(sources("script-src")).toEqual(["'self'"]);
      expect(sources("frame-ancestors")?.sort()).toEqual(ancestors.sort());
      expect(response.headers["cross-origin-resource-policy"]).toBe(resources);
    },
  );
});
