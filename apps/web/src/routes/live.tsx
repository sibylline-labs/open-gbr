import { createFileRoute } from "@tanstack/react-router";
import { Live } from "../components/Live.tsx";
import { parseLiveSearch } from "../lib/live-search.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/live")({
  validateSearch: parseLiveSearch,
  head: () => routeHead("/live"),
  component: () => <Live search={Route.useSearch()} />,
});
