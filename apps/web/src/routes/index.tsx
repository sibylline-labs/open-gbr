import { createFileRoute } from "@tanstack/react-router";
import { Home } from "../components/Home.tsx";
import { londonNow } from "../lib/journey-search.ts";
import { HOME_PAGE, pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/")({
  // Read once and sent with the page, so the form's dates match on both sides of hydration.
  loader: () => londonNow(),
  head: () => pageHead(HOME_PAGE),
  component: () => <Home now={Route.useLoaderData()} />,
});
