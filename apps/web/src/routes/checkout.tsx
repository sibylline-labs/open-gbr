import { createFileRoute } from "@tanstack/react-router";
import { Checkout } from "../components/Checkout.tsx";
import { parseJourneySearch } from "../lib/journey-search.ts";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/checkout")({
  validateSearch: parseJourneySearch,
  head: () =>
    pageHead({
      path: "/checkout",
      title: "Checkout | Open GBR",
      description:
        "Review your journey and approve it with a passkey to get a watermarked test eTicket. No booking fee, and no real payment is taken.",
    }),
  component: () => <Checkout search={Route.useSearch()} />,
});
