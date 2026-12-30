import { createFileRoute } from "@tanstack/react-router";
import { Results } from "../components/Results.tsx";
import { londonNow, parseJourneySearch } from "../lib/journey-search.ts";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/results")({
  validateSearch: parseJourneySearch,
  loader: () => londonNow(),
  head: () =>
    pageHead({
      path: "/results",
      title: "Trains and fares | Open GBR",
      description:
        "Compare trains and fares between any two Great Britain stations, with cheaper split tickets found for you and no booking fee.",
    }),
  component: () => <Results search={Route.useSearch()} now={Route.useLoaderData()} />,
});
