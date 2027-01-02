import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BuiltWorkerInfo } from "../../../scripts/build-workers.ts";
import { ensureBuiltWorker, findStaleWorkerSource } from "../../../scripts/e2e/harness.ts";

const tempRoots: string[] = [];

function createFixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "open-gbr-harness-"));
  tempRoots.push(root);
  return root;
}

function writeAt(root: string, relPath: string, content: string, epochSeconds: number): string {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  const stamp = new Date(epochSeconds * 1000);
  utimesSync(full, stamp, stamp);
  return full;
}

function writeBuiltOutput(
  root: string,
  appDir: string,
  configEpochSeconds: number,
  bundleEpochSeconds = configEpochSeconds,
): BuiltWorkerInfo {
  const outputRel = `${appDir}/.cloudflare/output/v1/workers/default`;
  const configPath = writeAt(
    root,
    `${outputRel}/worker.config.json`,
    JSON.stringify({ name: "test-worker", manifest: { mainModule: "index.js" } }),
    configEpochSeconds,
  );
  const bundleDir = join(root, outputRel, "bundle");
  writeAt(root, `${outputRel}/bundle/index.js`, "export default {};\n", bundleEpochSeconds);
  return {
    appDir: join(root, appDir),
    workerName: "test-worker",
    outputDir: join(root, outputRel),
    configPath,
    bundleDir,
    mainModule: "index.js",
    assetsDir: undefined,
  };
}

function failingRebuild(): BuiltWorkerInfo {
  throw new Error("cf build exited 1");
}

function makeRecorder(root: string, appDir: string, nextEpochSeconds = 300) {
  const calls: string[] = [];
  const rebuild = (targetAppDir: string, targetRoot: string): BuiltWorkerInfo => {
    calls.push(`${targetRoot}:${targetAppDir}`);
    return writeBuiltOutput(targetRoot, targetAppDir, nextEpochSeconds);
  };
  return { calls, rebuild, expectedKey: `${root}:${appDir}` };
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ensureBuiltWorker staleness detection", () => {
  // admits: boundary-io: verifies real fs.statSync mtime comparison skips rebuild when bundle is newer than all inputs
  test("fresh output skips rebuild", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/index.ts", "export const ok = true;\n", 100);
    writeAt(root, "package.json", JSON.stringify({ name: "fixture" }), 100);
    const built = writeBuiltOutput(root, "apps/web", 200);
    const rec = makeRecorder(root, "apps/web");

    const result = ensureBuiltWorker("apps/web", root, rec.rebuild);

    expect(findStaleWorkerSource("apps/web", built, root)).toBeUndefined();
    expect(result.workerName).toBe("test-worker");
    expect(rec.calls).toEqual([]);
  });

  // admits: boundary-io: verifies newer file under <appDir>/src returns its relative path and triggers rebuild
  test("stale app source triggers rebuild", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/index.ts", "export const ok = true;\n", 100);
    writeBuiltOutput(root, "apps/web", 200);
    writeAt(root, "apps/web/src/edited.ts", "export const changed = true;\n", 250);
    const rec = makeRecorder(root, "apps/web");

    ensureBuiltWorker("apps/web", root, rec.rebuild);

    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: verifies SKIP_DIRS excludes test/, scripts/, and unrelated sibling apps from invalidation
  test("test files, app scripts, and unrelated apps do not trigger rebuild", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/index.ts", "export const ok = true;\n", 100);
    const built = writeBuiltOutput(root, "apps/web", 200);
    writeAt(root, "apps/web/test/page.test.ts", "export {};\n", 250);
    writeAt(root, "apps/web/scripts/helper.ts", "export {};\n", 250);
    writeAt(root, "apps/other/src/index.ts", "export const other = 1;\n", 250);
    const rec = makeRecorder(root, "apps/web");

    ensureBuiltWorker("apps/web", root, rec.rebuild);

    expect(findStaleWorkerSource("apps/web", built, root)).toBeUndefined();
    expect(rec.calls).toEqual([]);
  });

  // admits: boundary-io: verifies @open-gbr/* package resolution via exports invalidates importing workers
  test("stale workspace package triggers rebuild", () => {
    const root = createFixtureRepo();
    writeAt(
      root,
      "packages/rail-core/package.json",
      JSON.stringify({ name: "@open-gbr/rail-core", exports: { ".": "./src/index.ts" } }),
      100,
    );
    writeAt(root, "packages/rail-core/src/index.ts", "export { fare } from './money.ts';\n", 100);
    writeAt(root, "apps/web/src/index.ts", "import { fare } from '@open-gbr/rail-core';\nexport { fare };\n", 100);
    const built = writeBuiltOutput(root, "apps/web", 200);
    writeAt(root, "packages/rail-core/src/money.ts", "export const fare = 1234;\n", 250);
    const rec = makeRecorder(root, "apps/web");

    expect(findStaleWorkerSource("apps/web", built, root)).toBe("packages/rail-core/src/money.ts");
    ensureBuiltWorker("apps/web", root, rec.rebuild);
    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: verifies Bun.Transpiler.scanImports tracks cross-app runtime imports and ignores import type
  test("stale cross-app value import triggers rebuild while import type does not", () => {
    const root = createFixtureRepo();
    writeAt(
      root,
      "apps/gateway/src/index.ts",
      [
        "import type { WalletView } from '../../web/src/view.ts';",
        "import { HEADER } from '../../accounts/src/header.ts';",
        "export type { WalletView };",
        "export { HEADER };",
      ].join("\n"),
      100,
    );
    writeAt(root, "apps/web/src/view.ts", "export type WalletView = { readonly id: string };\n", 250);
    writeAt(root, "apps/accounts/src/header.ts", "export const HEADER = 'x-passenger';\n", 100);
    const built = writeBuiltOutput(root, "apps/gateway", 200);

    expect(findStaleWorkerSource("apps/gateway", built, root)).toBeUndefined();

    writeAt(root, "apps/accounts/src/header.ts", "export const HEADER = 'x-user';\n", 250);
    const rec = makeRecorder(root, "apps/gateway");

    expect(findStaleWorkerSource("apps/gateway", built, root)).toBe("apps/accounts/src/header.ts");
    ensureBuiltWorker("apps/gateway", root, rec.rebuild);
    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: verifies Math.min(configMtime, mainModuleMtime) catches partial/interrupted builds
  test("bundle older than worker.config.json triggers rebuild when source sits between them", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/accounts/src/index.ts", "export const v = 2;\n", 150);
    const built = writeBuiltOutput(root, "apps/accounts", 200, 100);
    const rec = makeRecorder(root, "apps/accounts");

    expect(findStaleWorkerSource("apps/accounts", built, root)).toBe("apps/accounts/src/index.ts");
    ensureBuiltWorker("apps/accounts", root, rec.rebuild);
    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: preserves missing-output automatic build contract
  test("missing output triggers rebuild", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/accounts/src/index.ts", "export const v = 1;\n", 100);
    const rec = makeRecorder(root, "apps/accounts");

    const built = ensureBuiltWorker("apps/accounts", root, rec.rebuild);

    expect(built.workerName).toBe("test-worker");
    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: verifies thrown rebuild failure names the manual build command and preserves cause
  test("rebuild failure fails loud with manual build command", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/index.ts", "export const v = 2;\n", 250);
    writeBuiltOutput(root, "apps/web", 200);

    expect(() => ensureBuiltWorker("apps/web", root, failingRebuild)).toThrow(
      /bun scripts\/build-workers\.ts apps\/web/,
    );
  });

  // admits: boundary-io: verifies transpiler parse failure treats file as stale rather than reusing old bundle
  test("syntax error in source file fails closed as stale", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/broken.ts", "export const = ;;;\n", 100);
    const built = writeBuiltOutput(root, "apps/web", 200);
    const rec = makeRecorder(root, "apps/web");

    expect(findStaleWorkerSource("apps/web", built, root)).toBe("apps/web/src/broken.ts");
    ensureBuiltWorker("apps/web", root, rec.rebuild);
    expect(rec.calls).toEqual([rec.expectedKey]);
  });

  // admits: boundary-io: verifies root config files invalidate built Worker output when edited
  test("newer root tsconfig.json triggers rebuild", () => {
    const root = createFixtureRepo();
    writeAt(root, "apps/web/src/index.ts", "export const ok = true;\n", 100);
    const built = writeBuiltOutput(root, "apps/web", 200);
    writeAt(root, "tsconfig.json", JSON.stringify({ compilerOptions: {} }), 250);
    const rec = makeRecorder(root, "apps/web");

    expect(findStaleWorkerSource("apps/web", built, root)).toBe("tsconfig.json");
    ensureBuiltWorker("apps/web", root, rec.rebuild);
    expect(rec.calls).toEqual([rec.expectedKey]);
  });
});
