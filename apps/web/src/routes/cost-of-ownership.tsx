import { createFileRoute } from "@tanstack/react-router";
import { CostOfOwnership } from "../components/CostOfOwnership.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/cost-of-ownership")({
  head: () =>
    pageHead({
      path: "/cost-of-ownership",
      title: "Cost of Ownership | Open GBR",
      description:
        "Itemised 10-year hosting, multi-cloud failover, zero-RPO database, 24/7 SRE and card-acquiring receipts vs. DFTO 069/25\u2019s \u00a3804m ceiling.",
    }),
  component: CostOfOwnership,
});
