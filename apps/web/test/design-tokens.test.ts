import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(join(APP, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(tsx?|css|html)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("corner radius scale", () => {
  // admits: boundary-io: reads the shipped sources for pill classes in states that no page load in ui-layout.test.ts renders, such as disabled or error branches.
  test("no source file uses a pill radius", () => {
    const pill = /rounded(-[a-z]{1,2})?-full|9999px|border-radius:\s*(9|[1-9]\d+)px|calc\(infinity/;
    const offenders = [...sourceFiles("src"), ...sourceFiles("public")].flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          pill.test(line) ? [`${file.slice(APP.length + 1)}:${index + 1} ${line.trim()}`] : [],
        ),
    );
    expect(offenders).toEqual([]);
  });
});
