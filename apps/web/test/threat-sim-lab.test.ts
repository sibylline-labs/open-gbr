import { describe, expect, test } from "bun:test";
import { runThreatSimSuite } from "@open-gbr/threat-sim";
import { runCanonicalDstLab } from "../src/components/ThreatSimLab.tsx";
import { evaluatePragmaEstate, OPEN_GBR_VIRTUAL_REPO } from "../src/lib/pragma-snapshot.ts";

describe("Real @open-gbr/threat-sim, @open-gbr/rail-twins DST Lab & Auto-Synced Pragma Graph", () => {
  // admits: integration: executes real @open-gbr/threat-sim suite against the auto-synced OPEN_GBR_VIRTUAL_REPO snapshot blocking 8/8 attacks and killing 8/8 mutants.
  test("runs real @open-gbr/threat-sim suite with synced OPEN_GBR_VIRTUAL_REPO blocking 8/8 attacks and killing 8/8 mutants", async () => {
    const report = await runThreatSimSuite({
      dstSeeds: 50,
      workspace: OPEN_GBR_VIRTUAL_REPO,
      runtimeMode: "browser-pure",
    });

    expect(report.summary.totalScenarios).toBe(8);
    expect(report.summary.attacksBlocked).toBe(8);
    expect(report.summary.mutantsKilled).toBe(8);
    expect(report.summary.passed).toBe(true);

    for (const scenario of report.scenarios) {
      expect(scenario.attackBlocked).toBe(true);
      expect(scenario.mutantKilled).toBe(true);
      expect(scenario.vectors.length).toBeGreaterThan(0);
      expect(scenario.mutant.evidence.length).toBeGreaterThan(10);
    }
  });

  // admits: integration: proves Browser DST Seed Lab runs all 3 canonical @open-gbr/rail-twins suites passing clean implementations and shrinking negative mutants.
  test("runs all 3 canonical @open-gbr/rail-twins DST suites passing clean and shrinking negative mutants", () => {
    for (const suiteId of ["rars2-quota", "delay-repay", "lennon-conservation"] as const) {
      const clean = runCanonicalDstLab({
        suiteId,
        startSeed: 1,
        seedCount: 60,
        capacity: 8,
        injectMutant: false,
      });
      expect(clean.status).toBe("pass");
      expect(clean.seedsRun).toBe(60);
      expect(clean.counterexample).toBeNull();

      const mutant = runCanonicalDstLab({
        suiteId,
        startSeed: 1,
        seedCount: 60,
        capacity: 8,
        injectMutant: true,
      });
      expect(mutant.status).toBe("fail");
      expect(mutant.counterexample).not.toBeNull();
      expect(mutant.counterexample!.minimalSteps.length).toBeGreaterThan(0);
    }
  });

  // admits: integration: verifies auto-synced Pragma 2.0 snapshot matches the repo's own service topology and flags every boundary mutation.
  test("verifies synced OPEN_GBR_VIRTUAL_REPO parses every service with real edges and flags all 4 boundary mutations", () => {
    const clean = evaluatePragmaEstate("clean");
    expect(clean.nodes.map((n) => n.id).toSorted()).toEqual([
      "open-gbr-accounts",
      "open-gbr-campaign",
      "open-gbr-chat",
      "open-gbr-clients",
      "open-gbr-darwin-ingest",
      "open-gbr-gateway",
      "open-gbr-journey",
      "open-gbr-live-ingest",
      "open-gbr-tis",
      "open-gbr-web",
    ]);
    expect(clean.verification.errors).toHaveLength(0);
    expect(clean.edges.some((e) => e.from === "open-gbr-web" && e.to === "open-gbr-gateway")).toBe(true);
    expect(clean.edges.some((e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-campaign")).toBe(true);
    expect(clean.edges.some((e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-darwin-ingest")).toBe(true);
    expect(clean.edges.some((e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-journey")).toBe(true);
    expect(clean.edges.some((e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-tis")).toBe(true);
    expect(clean.edges.some((e) => e.from === "open-gbr-gateway" && e.to === "open-gbr-live-ingest")).toBe(true);

    const bffBypass = evaluatePragmaEstate("bff-to-tis");
    expect(bffBypass.verification.errors.some((e) => e.slug === "arch-call-denied")).toBe(true);
    expect(bffBypass.edges.some((e) => e.violated)).toBe(true);

    const openMoney = evaluatePragmaEstate("open-money-door");
    expect(openMoney.verification.errors.some((e) => e.slug === "finance-money-door-open")).toBe(true);

    const custody = evaluatePragmaEstate("custody-leak");
    expect(custody.verification.errors.some((e) => e.slug === "custody-sink-violation")).toBe(true);

    const gatewayVendor = evaluatePragmaEstate("gateway-vendor");
    expect(gatewayVendor.verification.errors.length).toBeGreaterThan(0);
    expect(gatewayVendor.verification.errors.some((e) => e.slug === "arch-vendor-forbidden")).toBe(true);
  });
});
