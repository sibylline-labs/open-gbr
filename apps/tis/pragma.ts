import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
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
