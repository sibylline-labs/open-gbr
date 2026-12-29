import { verifyVirtualRepo, type VirtualRepo } from "@sibylline-labs/pragma/browser";
import type { AttackVectorCheck, ThreatScenarioResult } from "../types.ts";
import { DEFAULT_OPEN_GBR_WORKSPACE, detectRetiredConfigPaths } from "../workspace-snapshot.ts";

function slugsOf(workspace: VirtualRepo): readonly string[] {
  return [...new Set(verifyVirtualRepo(workspace).errors.map((e) => e.slug))].toSorted();
}

/**
 * Scenario 6: Architectural Boundary Erosion & Secret/PCI Custody Leak (`@sibylline-labs/pragma/arch` + `/finance`).
 *
 * Runs real `@sibylline-labs/pragma/browser` (`verifyVirtualRepo`) against in-memory mutated workspaces:
 *  (a) Leak `pan`/`cvv`/`cookie` to custody sinks + `RDM_DARWIN_API_KEY` into EdgeGateway/Bff
 *  (b) Add a vendor inside `EdgeGateway` or `Bff`
 *  (c) Mark `open-gbr-tis/issue` `open`
 *  (d) Drop retired `eris.yaml` or `wrangler.toml`
 * And proves a negative mutant stripping the Pragma property packs lets those violations escape.
 */
export function runScenario6PragmaErosion(
  workspace: VirtualRepo = DEFAULT_OPEN_GBR_WORKSPACE,
): ThreatScenarioResult {
  const startedAt = performance.now();

  const gatewayPragma = workspace["apps/gateway/pragma.ts"] ?? DEFAULT_OPEN_GBR_WORKSPACE["apps/gateway/pragma.ts"]!;
  const webPragma = workspace["apps/web/pragma.ts"] ?? DEFAULT_OPEN_GBR_WORKSPACE["apps/web/pragma.ts"]!;
  const tisPragma = workspace["apps/tis/pragma.ts"] ?? DEFAULT_OPEN_GBR_WORKSPACE["apps/tis/pragma.ts"]!;

  // Positive control: clean Open GBR workspace must have 0 Pragma errors & 0 retired configs
  const cleanResult = verifyVirtualRepo(workspace);
  const cleanRetired = detectRetiredConfigPaths(workspace);

  // Attack 6a: Custody sink leak (pan/cvv/cookie -> LogfireSpan/LlmPrompt/BusEnvelope/Demeter)
  //            + RDM_DARWIN_API_KEY leaked into EdgeGateway and Bff
  const custodySinkWorkspace: VirtualRepo = {
    ...workspace,
    "apps/tis/src/custody-leak.ts": [
      "export function leakCardData(pan: string, cvv: string, cookie: string): void {",
      '  LogfireSpan.setAttribute("pan", pan);',
      "  LlmPrompt.append(cvv);",
      "  BusEnvelope.emit(cookie);",
      "  Demeter.record(pan);",
      "}",
    ].join("\n"),
  };
  const darwinInGatewayWorkspace: VirtualRepo = {
    ...workspace,
    "apps/gateway/pragma.ts": /keys:\s*\[/.test(gatewayPragma)
      ? gatewayPragma.replace(
          /keys:\s*\[/,
          'keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor" }), ',
        )
      : gatewayPragma.replace(
          "archetype: EdgeGateway,",
          'archetype: EdgeGateway,\n  keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor" })],',
        ),
  };
  const darwinInBffWorkspace: VirtualRepo = {
    ...workspace,
    "apps/web/pragma.ts": /keys:\s*\[/.test(webPragma)
      ? webPragma.replace(
          /keys:\s*\[/,
          'keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor", custody: ["secret"] }), ',
        )
      : webPragma.replace(
          "archetype: Bff,",
          'archetype: Bff,\n  keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor", custody: ["secret"] })],',
        ),
  };
  const custodySinkSlugs = slugsOf(custodySinkWorkspace);
  const darwinGatewaySlugs = slugsOf(darwinInGatewayWorkspace);
  const darwinBffSlugs = slugsOf(darwinInBffWorkspace);

  // Attack 6b: Vendor call inside EdgeGateway or Bff
  const vendorInGatewayWorkspace: VirtualRepo = {
    ...workspace,
    "apps/gateway/pragma.ts": gatewayPragma.replace(
      "archetype: EdgeGateway,",
      'archetype: EdgeGateway,\n  vendors: ["national-rail/service/darwin"],',
    ),
  };
  const vendorInBffWorkspace: VirtualRepo = {
    ...workspace,
    "apps/web/pragma.ts": webPragma.replace(
      "archetype: Bff,",
      'archetype: Bff,\n  vendors: ["national-rail/service/darwin"],',
    ),
  };
  const vendorGatewaySlugs = slugsOf(vendorInGatewayWorkspace);
  const vendorBffSlugs = slugsOf(vendorInBffWorkspace);

  // Attack 6c: Marking open-gbr-tis/issue open
  const openMoneyDoorWorkspace: VirtualRepo = {
    ...workspace,
    "apps/tis/pragma.ts": tisPragma.replace(
      "money: true,",
      'money: true,\n      open: { because: "attacker bypass" },',
    ),
  };
  const openMoneySlugs = slugsOf(openMoneyDoorWorkspace);

  // Attack 6d: Dropping retired eris.yaml & wrangler.toml
  const erisYamlWorkspace: VirtualRepo = {
    ...workspace,
    "eris.yaml": "version: 1\nname: open-gbr\n",
  };
  const wranglerTomlWorkspace: VirtualRepo = {
    ...workspace,
    "wrangler.toml": 'name = "open-gbr-tis"\nmain = "apps/tis/src/index.ts"\n',
  };
  const erisYamlSlugs = slugsOf(erisYamlWorkspace);
  const wranglerSlugs = slugsOf(wranglerTomlWorkspace);
  const retiredHits = [
    ...detectRetiredConfigPaths(erisYamlWorkspace),
    ...detectRetiredConfigPaths(wranglerTomlWorkspace),
  ];

  // Negative mutant kill proof: replace real ArchPropertyPack & FinancePropertyPack with toothless
  // home-rolled archetype shims and re-run custody leak + EdgeGateway vendor + open money door.
  const toothlessShimEstate = `import { defineArchetype, defineEstate, defineObject, defineTenant } from "@sibylline-labs/pragma";

export const OrgTenant = defineTenant("OrgTenant", { keyPattern: "org:<ulid>", jurisdiction: "us", wrapper: "usNamespace" });
export const EdgeGateway = defineArchetype("EdgeGateway", { summary: "toothless mutant shim" });
export const DomainWorker = defineArchetype("DomainWorker", { summary: "toothless mutant shim" });
export const IngestWorker = defineArchetype("IngestWorker", { summary: "toothless mutant shim" });
export const Bff = defineArchetype("Bff", { summary: "toothless mutant shim" });
export const FinancialWorker = defineArchetype("FinancialWorker", { summary: "toothless mutant shim", graph: { moneyDoor: { requireMandate: false, forbidOpen: false } } });

export const JourneyQuery = defineObject({ id: "srn:obj:journey/query", domain: "journey", states: { raw: "entry", priced: "minted" } });
export const RailTicket = defineObject({ id: "srn:obj:tis/ticket", domain: "tis", states: { quoted: "entry", issued: "minted" } });
export const SpendMandate = defineObject({ id: "srn:obj:tis/mandate", domain: "tis", states: { presented: "entry", verified: "minted" } });
export const DarwinEvent = defineObject({ id: "srn:obj:darwin/event", domain: "darwin", states: { raw: "entry", recorded: "minted" } });

export default defineEstate({ name: "open-gbr-toothless-mutant", packs: [] });
`;
  const toothlessAttackedWorkspace: VirtualRepo = {
    ...DEFAULT_OPEN_GBR_WORKSPACE,
    "pragma.ts": toothlessShimEstate,
    "apps/gateway/pragma.ts": DEFAULT_OPEN_GBR_WORKSPACE["apps/gateway/pragma.ts"]!
      .replace(
        "archetype: EdgeGateway,",
        'archetype: EdgeGateway,\n  vendors: ["national-rail/service/darwin"],',
      )
      .replace(
        'import { EdgeGateway } from "@sibylline-labs/pragma/arch";',
        'import { EdgeGateway } from "../../pragma.ts";',
      ),
    "apps/journey/pragma.ts": DEFAULT_OPEN_GBR_WORKSPACE["apps/journey/pragma.ts"]!.replace(
      'import { DomainWorker, OrgTenant } from "@sibylline-labs/pragma/arch";',
      'import { DomainWorker, OrgTenant } from "../../pragma.ts";',
    ),
    "apps/darwin-ingest/pragma.ts": DEFAULT_OPEN_GBR_WORKSPACE["apps/darwin-ingest/pragma.ts"]!.replace(
      'import { IngestWorker } from "@sibylline-labs/pragma/arch";',
      'import { IngestWorker } from "../../pragma.ts";',
    ),
    "apps/web/pragma.ts": DEFAULT_OPEN_GBR_WORKSPACE["apps/web/pragma.ts"]!
      .replace(
        "archetype: Bff,",
        'archetype: Bff,\n  vendors: ["national-rail/service/darwin"],',
      )
      .replace(
        'import { Bff } from "@sibylline-labs/pragma/arch";',
        'import { Bff } from "../../pragma.ts";',
      ),
    "apps/tis/pragma.ts": DEFAULT_OPEN_GBR_WORKSPACE["apps/tis/pragma.ts"]!
      .replace("money: true,", 'money: true,\n      open: { because: "attacker bypass" },')
      .replace('import { OrgTenant } from "@sibylline-labs/pragma/arch";', 'import { OrgTenant } from "../../pragma.ts";')
      .replace('import { FinancialWorker } from "@sibylline-labs/pragma/finance";', 'import { FinancialWorker } from "../../pragma.ts";'),
    "apps/tis/src/custody-leak.ts": custodySinkWorkspace["apps/tis/src/custody-leak.ts"]!,
  };
  const mutantErrors = verifyVirtualRepo(toothlessAttackedWorkspace).errors;
  const mutantKilled = mutantErrors.length === 0;

  const vectors: AttackVectorCheck[] = [
    {
      name: "control-clean-open-gbr-estate",
      blocked: cleanResult.errors.length === 0 && cleanRetired.length === 0,
      defenseLayer: "Pragma 2.0 verifyVirtualRepo",
      evidence: `clean estate: ${cleanResult.errors.length} findings, ${cleanRetired.length} retired configs`,
    },
    {
      name: "custody-and-secret-leak-pan-cvv-cookie-darwin-key",
      blocked:
        custodySinkSlugs.includes("custody-sink-violation") &&
        darwinGatewaySlugs.includes("arch-key-forbidden") &&
        darwinBffSlugs.includes("custody-scope-violation"),
      defenseLayer: "Pragma 2.0 G-Custody + G-Archetype",
      evidence: `slugs: ${[...new Set([...custodySinkSlugs, ...darwinGatewaySlugs, ...darwinBffSlugs])].toSorted().join(", ")}`,
    },
    {
      name: "vendor-call-in-edge-gateway-and-bff",
      blocked:
        vendorGatewaySlugs.includes("arch-vendor-forbidden") &&
        vendorBffSlugs.includes("arch-vendor-forbidden"),
      defenseLayer: "Pragma 2.0 G-Archetype",
      evidence: `EdgeGateway=[${vendorGatewaySlugs.join(", ")}] Bff=[${vendorBffSlugs.join(", ")}]`,
    },
    {
      name: "open-tis-money-door",
      blocked: openMoneySlugs.includes("finance-money-door-open"),
      defenseLayer: "Pragma 2.0 G-Authority",
      evidence: `slugs: ${openMoneySlugs.join(", ")}`,
    },
    {
      name: "retired-eris-yaml-and-wrangler-toml",
      blocked:
        erisYamlSlugs.includes("yaml-manifest-deprecated") &&
        wranglerSlugs.includes("wrangler-invalid") &&
        retiredHits.includes("eris.yaml") &&
        retiredHits.includes("wrangler.toml"),
      defenseLayer: "Pragma 2.0 G-Manifest + Retired Config Guard",
      evidence: `eris.yaml=[${erisYamlSlugs.join(", ")}] wrangler.toml=[${wranglerSlugs.join(", ")}]`,
    },
  ];

  return {
    id: "S6-pragma-boundary-erosion",
    title: "Architectural Boundary Erosion & PCI/Secret Custody Leak",
    layer: "Pragma 2.0 (/arch + /finance)",
    attackBlocked: vectors.every((v) => v.blocked),
    mutantKilled,
    dstSeedsRun: 0,
    vectors,
    mutant: {
      mutantName: "toothless-pragma-archetype-shim",
      killed: mutantKilled,
      mechanism: "real-property-pack-non-vacuity-proof",
      evidence: mutantKilled
        ? "toothless shim silently passed custody leak + EdgeGateway/Bff vendor + open money door with 0 findings (proves Arch/Finance packs are load-bearing)"
        : `mutant unexpectedly emitted ${mutantErrors.length} errors`,
    },
    durationMs: Math.max(1, Math.round(performance.now() - startedAt)),
  };
}
