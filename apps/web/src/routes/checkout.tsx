import { createFileRoute } from "@tanstack/react-router";
import { Checkout } from "../components/Checkout.tsx";
import { parseJourneySearch } from "../lib/journey-search.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/checkout")({
  validateSearch: parseJourneySearch,
  head: () => routeHead("/checkout"),
  component: () => <Checkout search={Route.useSearch()} />,
});
