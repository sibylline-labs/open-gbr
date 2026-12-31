import { createFileRoute } from "@tanstack/react-router";
import { Results } from "../components/Results.tsx";
import { londonNow, parseJourneySearch } from "../lib/journey-search.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/results")({
  validateSearch: parseJourneySearch,
  loader: () => londonNow(),
  head: () => routeHead("/results"),
  component: () => <Results search={Route.useSearch()} now={Route.useLoaderData()} />,
});
