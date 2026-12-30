import { createFileRoute } from "@tanstack/react-router";
import { Home } from "../components/Home.tsx";
import { londonNow } from "../lib/journey-search.ts";

export const Route = createFileRoute("/")({
  // Read once and sent with the page, so the form's dates match on both sides of hydration.
  loader: () => londonNow(),
  component: () => <Home now={Route.useLoaderData()} />,
});
