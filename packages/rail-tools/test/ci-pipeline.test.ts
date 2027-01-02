import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shardOf, testFiles } from "../../../scripts/ci.ts";

const repoRoot = join(import.meta.dir, "..", "..", "..");

// admits: a test file in a flavour the scanner forgets (.tsx, .spec.ts, _test.ts) runs under `bun test` locally
// but is silently skipped by CI; no lint or type rung sees which files a scanner picks up.
test("CI discovers every file name bun test runs", () => {
  const root = mkdtempSync(join(tmpdir(), "ci-discovery-"));
  try {
    const touch = (path: string, body = "export {};\n"): void => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), body);
    };
    const found = [
      "a/x.test.ts", "a/x.test.tsx", "a/x.spec.ts", "a/x_test.ts", "a/x_spec.js", "a/x.test.mjs", "a/x.test.cts",
      "a/upper.TEST.ts", "a/upper.SPEC.tsx", "a/upper_TEST.js", "b/y.spec.jsx",
    ];
    for (const path of found) touch(`apps/${path}`);
    touch("packages/p/browser.test.ts", 'import { open } from "./browser.ts";\n');
    // A string literal that only mentions a browser import is not one, as this very file shows.
    touch("packages/p/literal.test.ts", "touch('import { open } from \"./browser.ts\";');\n");
    for (const path of ["notes.ts", "contest.ts", "x.test.ts.snap", "x.tests.ts", "latest.tsx", "x.test.mtsx", "x.test.ctsx", "x.test.mjsx", "x.test.cjsx"]) {
      touch(`apps/a/${path}`);
    }

    const { unit, browser } = testFiles(root);
    expect([...unit].toSorted()).toEqual([...found.map((path) => `./apps/${path}`), "./packages/p/literal.test.ts"].toSorted());
    expect(browser).toEqual(["./packages/p/browser.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// admits: a file that mentions a browser import inside a string (this one) is classed as a Chrome test and then
// skipped by the unit gate, so the regression test never runs in `test`.
test("this file is run by the unit gate, not the browser gate", () => {
  const { unit, browser } = testFiles(repoRoot);
  expect(unit).toContain("./packages/rail-tools/test/ci-pipeline.test.ts");
  expect(browser).not.toContain("./packages/rail-tools/test/ci-pipeline.test.ts");
});

// admits: the aggregator is the one check branch protection requires; an empty needs list (renamed or removed jobs)
// must fail, and only a shell run of the real step proves that.
test("the ci aggregator step fails closed unless every result is success", () => {
  const workflow = Bun.YAML.parse(readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8")) as {
    jobs: { ci: { steps: { run?: string }[] } };
  };
  const script = workflow.jobs.ci.steps.map((step) => step.run).find((run) => run?.includes("$RESULTS")) ?? "";
  const exitFor = (results: string): number | null =>
    Bun.spawnSync(["bash", "-e", "-c", script], { env: { PATH: process.env.PATH ?? "", RESULTS: results } }).exitCode;

  expect(exitFor("success success")).toBe(0);
  expect(exitFor("")).toBe(1);
  for (const blank of [" ", "   ", "\t", "\n", " \n\t "]) expect(exitFor(blank)).toBe(1);
  expect(exitFor("success failure")).toBe(1);
  expect(exitFor("success cancelled")).toBe(1);
  expect(exitFor("success skipped")).toBe(1);
});

// admits: algorithmic: an off-by-one or tie-breaking bug in weighted LPT sharding could drop or duplicate a browser suite across CI matrix shards, or pile the slowest suite onto a shard with other tests.
test("shardOf partitions every browser file into one shard and isolates the heaviest suite", () => {
  const { browser } = testFiles(repoRoot);
  const shards = [1, 2, 3, 4].map((index) => shardOf(browser, index, 4));
  const flattened = shards.flat();

  expect(flattened.toSorted()).toEqual([...browser].toSorted());
  expect(new Set(flattened).size).toBe(browser.length);
  for (const shard of shards) expect(shard.length).toBeGreaterThan(0);

  const layoutShard = shards.find((shard) => shard.includes("./apps/web/test/ui-layout.test.ts"));
  expect(layoutShard).toEqual(["./apps/web/test/ui-layout.test.ts"]);
});
