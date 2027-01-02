import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testFiles } from "../../../scripts/ci.ts";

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
    const found = ["a/x.test.ts", "a/x.test.tsx", "a/x.spec.ts", "a/x_test.ts", "a/x.test.mjs", "b/y.spec.jsx"];
    for (const path of found) touch(`apps/${path}`);
    touch("packages/p/browser.test.ts", 'import { open } from "./browser.ts";\n');
    for (const path of ["notes.ts", "contest.ts", "x.test.ts.snap", "x.tests.ts", "latest.tsx"]) touch(`apps/a/${path}`);

    const { unit, browser } = testFiles(root);
    expect([...unit].toSorted()).toEqual(found.map((path) => `./apps/${path}`).toSorted());
    expect(browser).toEqual(["./packages/p/browser.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
  expect(exitFor("success failure")).toBe(1);
  expect(exitFor("success cancelled")).toBe(1);
  expect(exitFor("success skipped")).toBe(1);
});
