/** How `eris` runs this repo. `eris` reads it as text, so every value is a literal. Architecture is in `pragma.ts`. */
export default {
  kind: "root",
  service: "open-gbr",
  repo: { github: "open-gbr", conventions: { commit_subject_key: "none" } },
  ci: {
    local: {
      command: "bun scripts/ci.ts",
      gates: {
        "public-scrub": "bun scripts/ci.ts --only public-scrub",
        surfaces: "bun scripts/ci.ts --only surfaces",
        typecheck: "bun scripts/ci.ts --only typecheck",
        oxlint: "bun scripts/ci.ts --only oxlint",
        "ast-grep": "bun scripts/ci.ts --only ast-grep",
        "pragma-snapshot": "bun scripts/ci.ts --only pragma-snapshot",
        "audit-docs": "bun scripts/ci.ts --only audit-docs",
        "openapi-fresh": "bun scripts/ci.ts --only openapi-fresh",
        "pragma-lint": "bun scripts/ci.ts --only pragma-lint",
        "cf-build": "bun scripts/ci.ts --only cf-build",
        test: { run: "bun scripts/ci.ts --only test", failures: "^\\(fail\\) (.+?)(?: \\[[\\d.]+m?s\\])?$" },
        "test-browser": { run: "bun scripts/ci.ts --only test-browser", failures: "^\\(fail\\) (.+?)(?: \\[[\\d.]+m?s\\])?$" },
        "threat-sim": "bun scripts/ci.ts --only threat-sim",
      },
    },
  },
};
