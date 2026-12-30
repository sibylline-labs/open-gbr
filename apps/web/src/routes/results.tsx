import { createFileRoute } from "@tanstack/react-router";
import { Results } from "../components/Results.tsx";
import { londonNow, parseJourneySearch } from "../lib/journey-search.ts";

export const Route = createFileRoute("/results")({
  validateSearch: parseJourneySearch,
  loader: () => londonNow(),
  head: () => ({ meta: [{ title: "Trains and fares | Open GBR" }] }),
  component: () => <Results search={Route.useSearch()} now={Route.useLoaderData()} />,
});
