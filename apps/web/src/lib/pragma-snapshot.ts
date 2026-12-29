/**
 * Embedded in-memory snapshot of Open GBR's typed `pragma.ts` estate declarations,
 * parsed and verified live in the browser via `@sibylline-labs/pragma/browser`
 * (`parseV2Workspace`, `verifyVirtualRepo`, `inspectV2`) with zero Node/I/O dependencies.
 */

import {
  inspectV2,
  parseV2Workspace,
  verifyVirtualRepo,
  type ParsedService,
  type V2Workspace,
  type VerifyV2Result,
  type VirtualRepo,
} from "@sibylline-labs/pragma/browser";

export type BoundaryMutationId =
  | "clean"
  | "bff-to-tis"
  | "open-money-door"
  | "custody-leak"
  | "retired-config";

export const OPEN_GBR_VIRTUAL_REPO: VirtualRepo = {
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
  "apps/web/cloudflare.config.ts": `import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-web",
    compatibilityDate: "2026-07-01",
    entrypoint: "./src/server.ts",
    env: {
      GATEWAY: bindings.worker({ worker: "open-gbr-gateway" }),
    },
  },
});
`,
  "apps/web/src/index.ts": `import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
export const appDoor = defineDoor({
  door: "srn:door:open-gbr-web/app",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public UK national rail journey planner web application" },
});
export const gatewayClient = defineClient({
  to: "srn:door:open-gbr-gateway/api",
  in: ["srn:obj:journey/query#raw"],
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
  "apps/gateway/src/index.ts": `import { defineClient, defineDoor, defineTransition } from "@sibylline-labs/hera/v1/descriptors";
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
  "apps/journey/src/index.ts": `import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
export const searchDoor = defineDoor({
  door: "srn:door:open-gbr-journey/search",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public national rail fare and timetable search" },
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
      mandateScope: { family: "rail:ticket:issue", predicates: ["max_pence", "crs_route"] },
    }),
  },
});
`,
  "apps/tis/src/index.ts": `import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
export const issueDoor = defineDoor({
  door: "srn:door:open-gbr-tis/issue",
  accepts: ["srn:obj:tis/mandate#verified"],
});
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
  },
});
`,
  "apps/darwin-ingest/src/index.ts": `import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";
export const darwinFeedDoor = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/feed",
  exposure: "webhook",
  accepts: ["srn:obj:darwin/event#raw"],
  open: { because: "ingest webhook authenticated via RDM subscription token before queueing" },
});
export const darwinFeedClient = defineClient({
  to: "srn:res:national-rail/service/darwin",
  via: "https",
});
export const railEventsClient = defineClient({
  to: "srn:res:cloudflare/queue/rail-events",
  via: "queue:push",
});
`,
};

export function mutateVirtualRepo(mutation: BoundaryMutationId): VirtualRepo {
  switch (mutation) {
    case "clean":
      return OPEN_GBR_VIRTUAL_REPO;
    case "bff-to-tis":
      return {
        ...OPEN_GBR_VIRTUAL_REPO,
        "apps/web/pragma.ts": OPEN_GBR_VIRTUAL_REPO["apps/web/pragma.ts"]!.replace(
          "srn:door:open-gbr-gateway/api",
          "srn:door:open-gbr-tis/issue",
        ),
      };
    case "open-money-door":
      return {
        ...OPEN_GBR_VIRTUAL_REPO,
        "apps/tis/pragma.ts": OPEN_GBR_VIRTUAL_REPO["apps/tis/pragma.ts"]!.replace(
          "money: true,",
          'money: true, open: { because: "rogue bypass" },',
        ),
      };
    case "custody-leak":
      return {
        ...OPEN_GBR_VIRTUAL_REPO,
        "apps/tis/src/index.ts": `${OPEN_GBR_VIRTUAL_REPO["apps/tis/src/index.ts"]!}\nexport function logPayment(pan: string, cvv: string) { LogfireSpan.record({ pan, cvv }); }\n`,
      };
    case "retired-config":
      return {
        ...OPEN_GBR_VIRTUAL_REPO,
        "apps/web/eris.yaml": "service: open-gbr-web\n",
      };
  }
}

export interface GraphNodeView {
  readonly id: string;
  readonly label: string;
  readonly archetype: string;
  readonly x: number;
  readonly y: number;
  readonly doorCount: number;
  readonly clientCount: number;
  readonly hasError: boolean;
  readonly slice: string;
}

export interface GraphEdgeView {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly via: string;
  readonly violated: boolean;
}

export interface LivePragmaEvaluation {
  readonly mutation: BoundaryMutationId;
  readonly workspace: V2Workspace;
  readonly verification: VerifyV2Result;
  readonly nodes: readonly GraphNodeView[];
  readonly edges: readonly GraphEdgeView[];
}

const NODE_POSITIONS: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
  "open-gbr-web": { x: 24, y: 120 },
  "open-gbr-gateway": { x: 280, y: 120 },
  "open-gbr-journey": { x: 546, y: 36 },
  "open-gbr-tis": { x: 546, y: 204 },
  "open-gbr-darwin-ingest": { x: 280, y: 292 },
};

function targetServiceFromSrn(srn: string): string | null {
  if (srn.startsWith("srn:door:")) {
    return srn.slice("srn:door:".length).split("/")[0] ?? null;
  }
  if (srn.startsWith("srn:svc:")) {
    return srn.slice("srn:svc:".length);
  }
  return null;
}

export function evaluatePragmaEstate(mutation: BoundaryMutationId): LivePragmaEvaluation {
  const repo = mutateVirtualRepo(mutation);
  const workspace = parseV2Workspace(repo);
  const verification = verifyVirtualRepo(repo);

  const errorServices = new Set(verification.errors.map((e) => e.service));

  const nodes: GraphNodeView[] = workspace.services.map((svc: ParsedService, index: number) => {
    const pos = NODE_POSITIONS[svc.name] ?? { x: 60 + index * 160, y: 140 };
    return {
      id: svc.name,
      label: svc.name,
      archetype: svc.archetypeRef?.name ?? "Service",
      x: pos.x,
      y: pos.y,
      doorCount: svc.doors.length,
      clientCount: svc.clients.length,
      hasError: errorServices.has(svc.name),
      slice: inspectV2(workspace, svc.name) ?? `service ${svc.name}`,
    };
  });

  const edges: GraphEdgeView[] = [];
  for (const svc of workspace.services) {
    for (const client of svc.clients) {
      const target = targetServiceFromSrn(client.to);
      if (!target) continue;
      const violated = verification.errors.some(
        (e) =>
          e.service === svc.name &&
          (e.slug === "arch-call-denied" || e.slug === "arch-entrypoint-caller-denied"),
      );
      edges.push({
        id: `${svc.name}->${target}:${client.key}`,
        from: svc.name,
        to: target,
        via: client.via ?? "binding",
        violated,
      });
    }
  }

  return {
    mutation,
    workspace,
    verification,
    nodes,
    edges,
  };
}
