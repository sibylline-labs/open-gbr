import { createFileRoute } from "@tanstack/react-router";
import { Checkout } from "../components/Checkout.tsx";
import { parseJourneySearch } from "../lib/journey-search.ts";

export const Route = createFileRoute("/checkout")({
  validateSearch: parseJourneySearch,
  head: () => ({ meta: [{ title: "Checkout | Open GBR" }] }),
  component: () => <Checkout search={Route.useSearch()} />,
});
