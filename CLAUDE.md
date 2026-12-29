# CLAUDE.md — Agent Contributor Guide (`sibylline-labs/open-gbr`)

Open GBR is a **public, MIT-licensed** UK national rail retail reference implementation built on Cloudflare Workers, **Hera** (`@sibylline-labs/hera` + Effect v4 LTS), **Pragma 2.0** (`@sibylline-labs/pragma`), and **Mandate** (`@sibylline-labs/mandate`).

## Stack & Documentation References

Always consult the live public documentation before authoring new services, doors, routes, or tests:

* **Hera SDK (Effect v4 LTS):** https://docs.sibylline.group/hera/ (`node_modules/@sibylline-labs/hera`)
* **Pragma 2.0 (`pragma.ts`):** https://docs.sibylline.group/pragma/ (`node_modules/@sibylline-labs/pragma`)
* **Mandate:** https://docs.sibylline.group/mandate/ (`node_modules/@sibylline-labs/mandate`)

## Strict Rules

1. **Public repo hygiene:** Never put private tracker keys, internal URLs, private org IDs, or internal planning directories into commits, code, comments, or PR bodies.
2. **Effect v4 LTS + Hera only:** Verify Effect APIs against `node_modules/effect` `.d.ts` — never write Effect v3 idioms (`Context.Tag`, `catchAll`, `fork`, `@effect/platform`).
3. **Real Pragma 2.0 only:** Declare architecture in `pragma.ts` using `@sibylline-labs/pragma`, `@sibylline-labs/pragma/arch`, and `@sibylline-labs/pragma/finance`. Never create `eris.yaml`, `pragma.yaml`, or home-rolled Pragma shims.
4. **Cloudflare `cf` CLI only:** Use `cloudflare.config.ts` and `cf`. Never add `wrangler`, `wrangler.jsonc`, or `wrangler.toml`.
5. **Integer pence only (`Minted<Pence>`):** Zero floating-point arithmetic for fares, discounts, split savings, or Delay Repay refunds.
6. **Keep `README.md`, `NOTICE.md`, and `CONTRIBUTING.md` current** and linked to live Hera & Pragma 2.0 docs whenever new surfaces land.
7. **Supply-chain hardening:** Never weaken `.npmrc` or `bunfig.toml`.

## Verification

```bash
bun run ci
```
