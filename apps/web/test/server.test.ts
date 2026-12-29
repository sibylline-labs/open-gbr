import { describe, expect, test } from "bun:test";
import { createWebFetchHandler, type WebEnv, type WorkerWaitUntil } from "../src/server/gateway.ts";

const mockCtx: WorkerWaitUntil = {
  waitUntil() {
    // no-op for unit boundary check
  },
};

describe("open-gbr-web BFF Worker boundary", () => {
  const worker = createWebFetchHandler(
    () => new Response("<html><body>SSR</body></html>", { headers: { "content-type": "text/html" } }),
  );

  // admits: boundary-io: verifies /healthz, strict security headers, unbound-gateway explicit seeded degradation, bound-gateway proxying, and RFC 7807 error contract.
  test("serves /healthz, security headers, BFF gateway proxy, and RFC 7807 problem+json on invalid input", async () => {
    const healthRes = await worker.fetch(new Request("https://open-gbr.example/healthz"), {}, mockCtx);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(healthRes.headers.get("x-frame-options")).toBe("DENY");
    expect(healthRes.headers.get("content-security-policy")).toContain("default-src 'self'");
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect(healthBody.service).toBe("open-gbr-web");
    expect(healthBody.gatewayBound).toBe(false);

    // Unbound GATEWAY -> explicit seeded-reference response with exact Cardiff-Paddington £299 split
    const seededRes = await worker.fetch(
      new Request("https://open-gbr.example/api/journeys?corridor=cdf-pad&band=anytime"),
      {},
      mockCtx,
    );
    expect(seededRes.status).toBe(200);
    const seeded = (await seededRes.json()) as Record<string, unknown>;
    expect(seeded.source).toBe("seeded-reference");
    expect(seeded.throughPence).toBe(29900);
    expect(seeded.bookingFeePence).toBe(0);

    // Bound GATEWAY -> proxies strictly through defineClient boundary
    let calledUrl = "";
    const envWithGateway: WebEnv = {
      GATEWAY: {
        fetch: async (input: RequestInfo | URL) => {
          calledUrl = input instanceof Request ? input.url : String(input);
          return Response.json({ upstream: "open-gbr-gateway", ok: true });
        },
      } as unknown as Fetcher,
    };
    const liveRes = await worker.fetch(
      new Request("https://open-gbr.example/api/journeys?corridor=cdf-pad&band=offpeak"),
      envWithGateway,
      mockCtx,
    );
    expect(liveRes.status).toBe(200);
    expect(calledUrl).toContain("https://open-gbr-gateway/api/journeys?corridor=cdf-pad&band=offpeak");
    const liveBody = (await liveRes.json()) as Record<string, unknown>;
    expect(liveBody.source).toBe("gateway-live");
    expect(liveBody.gatewayBound).toBe(true);

    // Invalid corridor -> RFC 7807 problem+json
    const badRes = await worker.fetch(
      new Request("https://open-gbr.example/api/journeys?corridor=invalid-route"),
      {},
      mockCtx,
    );
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("content-type")).toContain("application/problem+json");
    const problem = (await badRes.json()) as Record<string, unknown>;
    expect(problem.type).toBe("urn:hera:error:invalid_request");
    expect(problem.code).toBe("invalid_request");
  });
});
