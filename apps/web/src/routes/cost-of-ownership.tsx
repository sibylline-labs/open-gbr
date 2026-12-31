import { createFileRoute } from "@tanstack/react-router";
import { CostOfOwnership } from "../components/CostOfOwnership.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/cost-of-ownership")({
  head: () => routeHead("/cost-of-ownership"),
  component: CostOfOwnership,
});
