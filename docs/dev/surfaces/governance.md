# Defect classes: governance

What to check on a change to the `governance` surface in `.claude/surfaces.yml`. Each class traces
to `scripts/ci.ts`, `scripts/deploy.ts`, `.github/workflows/`, `rules/`, and `CLAUDE.md`.

## V1: CI gate or rule-test fails open

**Shape:** a gate in `scripts/ci.ts`, `gates.yaml`, or `checks/open-gbr-governance.yaml` exits 0
when a required binary is missing, skips an empty target list, tolerates orphan `ast-grep`
rule-tests, or silently ignores a dirty working tree.

**Why it kills:** regressions in Pragma boundaries, integer-pence rules, OpenAPI freshness, docs
parity, or surface registries merge under a green checkmark.

**Fingerprint:** `scripts/ci.ts` or `scripts/check-surfaces.ts` swallowing exit codes, dropping a
gate from `ALL_CI_GATES`, or removing `Configuration not found!` detection in `runAstGrepGate`.

**Typical severity:** high.

**Check mode:** deterministic. `bun scripts/ci.ts --only public-scrub,surfaces,ast-grep,pragma-lint`.

## V2: External fork PR runs on self-hosted runner or unpinned Action

**Shape:** a GitHub Actions workflow runs untrusted fork PR code on a self-hosted `sib-*` runner,
or references a third-party GitHub Action by mutable tag instead of a full 40-character commit SHA.

**Why it kills:** fork PR code executes arbitrary commands inside the self-hosted runner network,
or a compromised upstream Action tag injects code into CI.

**Fingerprint:** `.github/workflows/*.yml` using `runs-on: sib-*` without the
`head.repo.full_name == github.repository` guard, or `uses: owner/repo@vN` without a commit SHA.

**Typical severity:** critical.

**Check mode:** hybrid. Review every workflow diff; verify SHA pins and fork fallback conditions.

## V3: Supply-chain hardening weakened

**Shape:** `.npmrc` removes or loosens `ignore-scripts=true`, `minimum-release-age`, or
`audit-level`, or `bunfig.toml` re-enables arbitrary lifecycle scripts.

**Why it kills:** a compromised transitive npm dependency executes arbitrary code during install on
developer machines and CI runners.

**Fingerprint:** diffs to `.npmrc` or `bunfig.toml` removing or lowering supply-chain directives,
or CI install commands passing `--ignore-scripts=false`.

**Typical severity:** critical.

**Check mode:** deterministic. Review every `.npmrc` and `bunfig.toml` diff.

## V4: Public repository leak or retired config introduced

**Shape:** a commit adds private tracker keys, `thoughts/` planning files, internal URLs,
`wrangler.*`, `eris.yaml`, or `pragma.yaml`, or weakens `public-scrub` in `scripts/ci.ts`.

**Why it kills:** leaks private operational metadata into the public MIT repository or reintroduces
retired tooling banned by the estate.

**Fingerprint:** `scripts/ci.ts` removing patterns from `RETIRED_FILE_RE`, `PRIVATE_KEY_RE`, or the
`thoughts/` check; new files failing `bun scripts/ci.ts --only public-scrub`.

**Typical severity:** high.

**Check mode:** deterministic. `bun scripts/ci.ts --only public-scrub`.

## V5: Deploy preflight or threat-sim/surface bar weakened

**Shape:** `scripts/deploy.ts` drops domain-matching checks (`PASSKEY_RP_ID`, `PASSKEY_ORIGIN`,
`OAUTH_ISSUER`, `API_ORIGIN`), allows `ACCOUNTS_ALLOW_DEV_OTP` in hosted deploys, or skips the
gateway upgrade-order check; or `packages/threat-sim` removes an attack vector/mutant; or
`.claude/surfaces.yml` / `REVIEW.md` removes a surface, door link, or review bar.

**Why it kills:** breaks passkey/OAuth verification in production, exposes dev OTP codes publicly,
or silently widens the merge bar for tier-1 surfaces.

**Fingerprint:** weakened assertions in `scripts/deploy.ts`, reduced vector/mutant counts in
`packages/threat-sim/src/runner.ts`, or removed entries in `.claude/surfaces.yml` (caught by
`eris gate monotone`).

**Typical severity:** high.

**Check mode:** hybrid. `bun run threat-sim`, `bun scripts/ci.ts --only surfaces`, and
`eris gate monotone --base main`.
