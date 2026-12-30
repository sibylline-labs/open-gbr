import { expect, test } from "bun:test";
import { join } from "node:path";

/** Bundles for the browser and lists every platform module the bundle asked for, at any depth. */
async function platformImports(entry: string): Promise<{ readonly built: boolean; readonly asked: readonly string[] }> {
  const asked: string[] = [];
  const { success } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    plugins: [
      {
        name: "platform-imports",
        setup(build) {
          build.onResolve({ filter: /^(node|cloudflare|bun):/ }, ({ path }) => {
            asked.push(path);
            return undefined;
          });
        },
      },
    ],
  });
  return { built: success, asked };
}

// admits: boundary-io: a dependency can pull in a platform module that no lint of this source would see.
test("the whole dependency tree bundles for the browser without a platform module", async () => {
  expect(await platformImports(join(import.meta.dir, "../src/index.ts"))).toEqual({ built: true, asked: [] });
  // Control: this script imports node:fs, so an empty list above means none, not that nothing looked.
  expect((await platformImports(join(import.meta.dir, "../../../scripts/ci.ts"))).asked).toContain("node:fs");
});
