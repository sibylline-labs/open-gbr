/**
 * Writes `docs/openapi.json`, the API's document as the hosted site serves it, so that a change to the API shows in review.
 * The gateway makes its own from the same schemas and never reads this file.
 *
 * Usage:
 *   bun scripts/openapi.ts          # write it
 *   bun scripts/openapi.ts --check  # fail if it is out of date
 */
import "@sibylline-labs/hera/testing/bun-preload";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { hostedOAuth } from "../apps/accounts/passkey-site.ts";

const ROOT = join(import.meta.dir, "..");
const TARGET = join(ROOT, "docs", "openapi.json");

const { openApiDocument } = await import("../apps/gateway/src/openapi.ts");
const fresh = `${JSON.stringify(openApiDocument({ issuer: hostedOAuth.OAUTH_ISSUER, api: hostedOAuth.API_ORIGIN }), null, 2)}\n`;
const name = relative(ROOT, TARGET);

if (!process.argv.includes("--check")) {
  writeFileSync(TARGET, fresh);
  console.log(`  OK: wrote ${name}`);
} else {
  const held = existsSync(TARGET) ? readFileSync(TARGET, "utf8").replaceAll("\r\n", "\n") : "";
  if (held !== fresh) {
    const [was, is] = [held.split("\n"), fresh.split("\n")];
    const line = is.findIndex((text, index) => text !== was[index]);
    console.error(`  FAIL: ${name} no longer says what the gateway's schemas say, from line ${line + 1}: ${(is[line] ?? "").trim()}\n  Run: bun scripts/openapi.ts`);
    process.exit(1);
  }
  console.log(`  OK: ${name} is up to date`);
}
