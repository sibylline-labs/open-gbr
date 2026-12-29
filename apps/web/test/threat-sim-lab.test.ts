import { describe, expect, test } from "bun:test";
import { evaluatePragmaEstate } from "../src/lib/pragma-snapshot.ts";
import { runAllThreatVectors, runBrowserDstLab } from "../src/lib/threat-sim-lab.ts";

describe("Browser Threat Sim, DST Seed Lab & Live Pragma Graph", () => {
  // admits: integration: executes real HeraDst.run and @sibylline-labs/pragma/browser proofs across all 7 rail-retail attack vectors and negative mutants.
  test("executes all 7 browser threat-sim vectors blocking attacks and killing negative mutants", () => {
    const scorecard = runAllThreatVectors();

    expect(scorecard.totalVectors).toBe(7);
    expect(scorecard.attacksBlocked).toBe(7);
    expect(scorecard.mutantsKilled).toBe(7);
    expect(scorecard.allPassed).toBe(true);

    for (const vector of scorecard.vectors) {
      expect(vector.attackBlocked).toBe(true);
      expect(vector.mutantKilled).toBe(true);
      expect(vector.attackEvidence.length).toBeGreaterThan(10);
      expect(vector.mutantEvidence.length).toBeGreaterThan(10);
    }
  });

  // admits: integration: proves interactive Browser DST Seed Lab passes clean implementations and shrinks buggy mutants to minimal counterexamples across all 3 rail suites.
  test("browser DST Seed Lab passes clean suites and catches + shrinks buggy mutants", () => {
    for (const suiteId of ["rars2-quota", "delay-repay", "lennon-conservation"] as const) {
      const clean = runBrowserDstLab({
        suiteId,
        startSeed: 1,
        seedCount: 60,
        capacity: 8,
        injectMutant: false,
      });
      expect(clean.status).toBe("pass");
      expect(clean.seedsRun).toBe(60);
      expect(clean.counterexample).toBeNull();

      const mutant = runBrowserDstLab({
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

  // admits: integration: verifies embedded Pragma 2.0 estate snapshot parses all 5 services cleanly and catches every live architectural/custody mutation.
  test("live Pragma workspace snapshot parses all 5 services cleanly and flags every injected boundary mutation", () => {
    const clean = evaluatePragmaEstate("clean");
    expect(clean.nodes.map((n) => n.id).toSorted()).toEqual([
      "open-gbr-darwin-ingest",
      "open-gbr-gateway",
      "open-gbr-journey",
      "open-gbr-tis",
      "open-gbr-web",
    ]);
    expect(clean.verification.errors).toHaveLength(0);
    expect(clean.edges.some((e) => e.from === "open-gbr-web" && e.to === "open-gbr-gateway")).toBe(true);

    const bffBypass = evaluatePragmaEstate("bff-to-tis");
    expect(bffBypass.verification.errors.some((e) => e.slug === "arch-call-denied")).toBe(true);
    expect(bffBypass.edges.some((e) => e.violated)).toBe(true);

    const openMoney = evaluatePragmaEstate("open-money-door");
    expect(openMoney.verification.errors.some((e) => e.slug === "finance-money-door-open")).toBe(true);

    const custody = evaluatePragmaEstate("custody-leak");
    expect(custody.verification.errors.some((e) => e.slug === "custody-sink-violation")).toBe(true);

    const retired = evaluatePragmaEstate("retired-config");
    expect(retired.verification.errors.some((e) => e.slug === "yaml-manifest-deprecated")).toBe(true);
  });
});
