import {
  defineClient,
  defineDoor,
  defineDurableObject,
  defineKey,
  defineObject,
  defineService,
} from "@sibylline-labs/pragma";
import { OrgTenant } from "@sibylline-labs/pragma/arch";
import { FinancialWorker } from "@sibylline-labs/pragma/finance";
import { RailTicket } from "../../pragma.ts";

export const TisSettlement = defineObject({
  id: "srn:obj:tis/settlement",
  domain: "tis",
  states: { quoted: "entry", reserved: "minted", settled: "minted" },
});

export const TisRefund = defineObject({
  id: "srn:obj:tis/refund",
  domain: "tis",
  states: { requested: "entry", reserved: "minted" },
});

export const TisExchange = defineObject({
  id: "srn:obj:tis/exchange",
  domain: "tis",
  states: { requested: "entry", reserved: "minted" },
});

export const TisRecovery = defineObject({
  id: "srn:obj:tis/recovery",
  domain: "tis",
  states: { requested: "entry", reserved: "minted" },
});

export const TisReviewAlert = defineObject({
  id: "srn:obj:tis/review-alert",
  domain: "tis",
  states: { raw: "entry" },
});

export default defineService("open-gbr-tis", {
  archetype: FinancialWorker,
  tenant: OrgTenant,
  owns: {
    objects: [RailTicket, TisSettlement, TisRefund, TisExchange, TisRecovery, TisReviewAlert],
    durableObjects: [
      defineDurableObject({ binding: "TisLedger", className: "TisLedger", jurisdiction: "us" }),
    ],
  },
  keys: [
    defineKey({ name: "TIS_ATTESTATION_KEY", category: "signing" }),
    defineKey({ name: "OPERATOR_ALERT_EMAIL", category: "domain" }),
  ],
  doors: {
    issue: defineDoor({
      door: "srn:door:open-gbr-tis/issue",
      entrypoint: "TisEntrypoint",
      methods: ["issue", "delayRepay", "exportNightlyLennon", "fulfilEticket", "verifyEticket", "ticketRecord", "quoteChange", "quoteRefund", "requestAssist", "readAssist", "amendAssist", "cancelAssist"],
      accepts: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
      allowedCallers: ["open-gbr-gateway"],
      money: true,
      mandateScope: { family: "rail:ticket_issue", predicates: ["max_pence", "crs_route"] },
    }),
    delayRepay: defineDoor({
      door: "srn:door:open-gbr-tis/delay-repay",
      entrypoint: "TisDelayRepayEntrypoint",
      methods: ["delayRepay"],
      accepts: [
        "srn:obj:tis/ticket#issued",
        "srn:obj:tis/mandate#verified",
        "srn:obj:darwin/event#recorded",
      ],
      allowedCallers: ["open-gbr-gateway", "open-gbr-darwin-ingest"],
      money: true,
      mandateScope: { family: "rail:delay_repay", predicates: ["max_pence", "ticket_utn"] },
    }),
    change: defineDoor({
      door: "srn:door:open-gbr-tis/change",
      entrypoint: "TisEntrypoint",
      methods: ["change"],
      accepts: ["srn:obj:tis/exchange#requested", "srn:obj:tis/mandate#verified"],
      allowedCallers: ["open-gbr-gateway"],
      money: true,
      mandateScope: { family: "rail:ticket_change", predicates: ["ticket_utn", "crs_route", "max_pence"] },
    }),
    refund: defineDoor({
      door: "srn:door:open-gbr-tis/refund",
      entrypoint: "TisEntrypoint",
      methods: ["refund"],
      accepts: ["srn:obj:tis/refund#requested", "srn:obj:tis/mandate#verified"],
      allowedCallers: ["open-gbr-gateway"],
      money: true,
      mandateScope: { family: "rail:ticket_refund", predicates: ["ticket_utn", "max_pence"] },
    }),
    // Not a money door: it finishes a purchase its passenger already approved, or posts one and reverses it to zero.
    recovery: defineDoor({
      door: "srn:door:open-gbr-tis/recovery",
      entrypoint: "TisEntrypoint",
      methods: ["orderStatus", "collectOrder", "recoveryQueue", "resolveOrder"],
      accepts: ["srn:obj:tis/recovery#requested", "srn:obj:clients/operator#verified"],
      allowedCallers: ["open-gbr-gateway"],
    }),
    reviewAlerts: defineDoor({
      door: "srn:door:open-gbr-tis/review-alerts",
      exposure: "queue",
      accepts: ["srn:obj:tis/review-alert#raw"],
    }),
  },
  clients: {
    mail: defineClient({
      to: "srn:res:cloudflare/email",
      via: "https",
    }),
    rars2: defineClient({
      to: "srn:res:rdg/service/rars2",
      via: "https",
      maxRetries: 0,
    }),
    rcs: defineClient({
      to: "srn:res:rdg/service/rcs",
      via: "https",
    }),
    tod: defineClient({
      to: "srn:res:rdg/service/tod",
      via: "https",
      maxRetries: 0,
    }),
    rspSigning: defineClient({
      to: "srn:res:rsp/service/signing",
      via: "https",
    }),
    passengerAssist: defineClient({
      to: "srn:res:rdg/service/passenger-assist",
      via: "https",
      maxRetries: 0,
    }),
    lennonExport: defineClient({
      to: "srn:res:rsp/service/lennon",
      via: "https",
      paymentRail: true,
      maxRetries: 0,
      amountFrom: "srn:obj:tis/settlement#reserved",
    }),
  },
});
