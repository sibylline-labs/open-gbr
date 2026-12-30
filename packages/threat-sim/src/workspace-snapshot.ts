import type { VirtualRepo } from "@sibylline-labs/pragma/browser";

/**
 * Pure browser-safe snapshot of Open GBR's Pragma 2.0 estate and service boundaries.
 *
 * Allows `@open-gbr/threat-sim` to run real `@sibylline-labs/pragma/browser` (`verifyVirtualRepo`)
 * mutations client-side in `apps/web` with zero filesystem or `node:*` imports.
 * In Bun CLI/CI, `scripts/threat-sim.ts` overrides this with the live on-disk repository files.
 */
export const DEFAULT_OPEN_GBR_WORKSPACE: VirtualRepo = {
  "pragma.ts": `import { defineEstate, defineObject } from "@sibylline-labs/pragma";
import { ArchPropertyPack } from "@sibylline-labs/pragma/arch";
import { FinancePropertyPack } from "@sibylline-labs/pragma/finance";

export const JourneyQuery = defineObject({
  id: "srn:obj:journey/query",
  domain: "journey",
  states: { raw: "entry", priced: "minted" },
});

export const RailTicket = defineObject({
  id: "srn:obj:tis/ticket",
  domain: "tis",
  states: { quoted: "entry", issued: "minted" },
});

export const SpendMandate = defineObject({
  id: "srn:obj:tis/mandate",
  domain: "tis",
  states: { presented: "entry", verified: "minted" },
});

export const DarwinEvent = defineObject({
  id: "srn:obj:darwin/event",
  domain: "darwin",
  states: { raw: "entry", recorded: "minted" },
});

export default defineEstate({
  name: "open-gbr",
  packs: [ArchPropertyPack, FinancePropertyPack],
});
`,
  "apps/gateway/pragma.ts": `import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { EdgeGateway } from "@sibylline-labs/pragma/arch";

export default defineService("open-gbr-gateway", {
  archetype: EdgeGateway,
  keys: [defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" })],
  doors: {
    api: defineDoor({
      door: "srn:door:open-gbr-gateway/api",
      exposure: "public",
      accepts: ["srn:obj:journey/query#raw"],
    }),
  },
  clients: {
    journey: defineClient({
      to: "srn:door:open-gbr-journey/search",
      via: "binding",
      entrypoint: "JourneyEntrypoint",
    }),
    tis: defineClient({
      to: "srn:door:open-gbr-tis/issue",
      via: "binding",
      entrypoint: "TisEntrypoint",
    }),
  },
});
`,
  "apps/gateway/src/index.ts": `import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor, defineTransition } from "@sibylline-labs/hera/v1/descriptors";

export const apiDoor = defineDoor({
  door: "srn:door:open-gbr-gateway/api",
  accepts: ["srn:obj:journey/query#raw", "srn:obj:tis/mandate#presented"],
  open: { because: "public national rail timetable search and mandate submission entrypoint" },
});

export const verifyMandate = defineTransition({
  name: "verify-mandate",
  from: ["srn:obj:tis/mandate#presented"],
  to: "srn:obj:tis/mandate#verified",
  anchor: { srn: "srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY" },
});

export const journeyClient = defineClient({
  to: "srn:door:open-gbr-journey/search",
  in: ["srn:obj:journey/query#raw"],
});

export const tisClient = defineClient({
  to: "srn:door:open-gbr-tis/issue",
  in: ["srn:obj:tis/mandate#verified"],
});

export default Hera.worker({ fetch: () => Response.json({ ok: true }) }, { service: "open-gbr-gateway" });
`,
  "apps/journey/pragma.ts": `import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
import { DomainWorker, OrgTenant } from "@sibylline-labs/pragma/arch";
import { JourneyQuery } from "../../pragma.ts";

export default defineService("open-gbr-journey", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: {
    objects: [JourneyQuery],
    durableObjects: [
      defineDurableObject({ binding: "JourneyStore", className: "JourneyStore", jurisdiction: "us" }),
    ],
  },
  doors: {
    search: defineDoor({
      door: "srn:door:open-gbr-journey/search",
      entrypoint: "JourneyEntrypoint",
      accepts: ["srn:obj:journey/query#raw"],
      allowedCallers: ["open-gbr-gateway"],
    }),
  },
});
`,
  "apps/tis/pragma.ts": `import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
import { OrgTenant } from "@sibylline-labs/pragma/arch";
import { FinancialWorker } from "@sibylline-labs/pragma/finance";
import { RailTicket } from "../../pragma.ts";

export default defineService("open-gbr-tis", {
  archetype: FinancialWorker,
  tenant: OrgTenant,
  owns: {
    objects: [RailTicket],
    durableObjects: [
      defineDurableObject({ binding: "TisLedger", className: "TisLedger", jurisdiction: "us" }),
    ],
  },
  doors: {
    issue: defineDoor({
      door: "srn:door:open-gbr-tis/issue",
      entrypoint: "TisEntrypoint",
      accepts: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
      allowedCallers: ["open-gbr-gateway"],
      money: true,
      mandateScope: { family: "rail:ticket_issue", predicates: ["max_pence", "crs_route"] },
    }),
    delayRepay: defineDoor({
      door: "srn:door:open-gbr-tis/delay-repay",
      entrypoint: "TisDelayRepayEntrypoint",
      accepts: [
        "srn:obj:tis/ticket#issued",
        "srn:obj:tis/mandate#verified",
        "srn:obj:darwin/event#recorded",
      ],
      allowedCallers: ["open-gbr-gateway", "open-gbr-darwin-ingest"],
      money: true,
      mandateScope: { family: "rail:delay_repay", predicates: ["max_pence", "ticket_utn"] },
    }),
  },
});
`,
  "apps/tis/src/index.ts": `import { Hera } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export const issueDoor = defineDoor({
  door: "srn:door:open-gbr-tis/issue",
  accepts: ["srn:obj:tis/mandate#verified"],
});

export const delayRepayDoor = defineDoor({
  door: "srn:door:open-gbr-tis/delay-repay",
  accepts: [
    "srn:obj:tis/ticket#issued",
    "srn:obj:tis/mandate#verified",
    "srn:obj:darwin/event#recorded",
  ],
});

export default Hera.worker(
  {
    fetch() {
      return Response.json({ ok: true, service: "open-gbr-tis", mode: "test-unaccredited" });
    },
  },
  { service: "open-gbr-tis" },
);
`,
  "apps/darwin-ingest/pragma.ts": `import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";
import { DarwinEvent } from "../../pragma.ts";

export default defineService("open-gbr-darwin-ingest", {
  archetype: IngestWorker,
  owns: { objects: [DarwinEvent] },
  keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor" })],
  vendors: ["national-rail/service/darwin"],
  doors: {
    webhook: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/feed",
      exposure: "webhook",
      accepts: ["srn:obj:darwin/event#raw"],
    }),
  },
  clients: {
    events: defineClient({
      to: "srn:res:cloudflare/queue/rail-events",
      via: "queue:push",
    }),
    // @pragma-allow arch-ingest-must-queue: rail-events queue consumer dispatches Delay Repay claims asynchronously after queue decoupling
    delayRepay: defineClient({
      to: "srn:door:open-gbr-tis/delay-repay",
      via: "binding",
      entrypoint: "TisDelayRepayEntrypoint",
    }),
  },
});
`,
  "apps/web/pragma.ts": `import { defineClient, defineDoor, defineService } from "@sibylline-labs/pragma";
import { Bff } from "@sibylline-labs/pragma/arch";

export default defineService("open-gbr-web", {
  archetype: Bff,
  doors: {
    app: defineDoor({
      door: "srn:door:open-gbr-web/app",
      exposure: "public",
      accepts: ["srn:obj:journey/query#raw"],
    }),
  },
  clients: {
    gateway: defineClient({
      to: "srn:door:open-gbr-gateway/api",
      via: "binding",
    }),
  },
});
`,
};

const RETIRED_CONFIG_RE =
  /(?:^|\/)(?:wrangler\.(?:toml|json|jsonc)|eris\.ya?ml|pragma(?:\.boundaries)?\.ya?ml)$/i;

/** Detects retired YAML/Wrangler manifests in a virtual workspace. */
export function detectRetiredConfigPaths(workspace: VirtualRepo): readonly string[] {
  return Object.keys(workspace)
    .filter((path) => RETIRED_CONFIG_RE.test(path))
    .toSorted();
}
