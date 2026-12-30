import { createFileRoute } from "@tanstack/react-router";
import { Live } from "../components/Live.tsx";
import { parseLiveSearch } from "../lib/live-search.ts";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/live")({
  validateSearch: parseLiveSearch,
  head: () =>
    pageHead({
      path: "/live",
      title: "Live trains | Open GBR",
      description:
        "Departure boards for Great Britain stations, showing platforms, delays and what Delay Repay would pay back.",
    }),
  component: () => <Live search={Route.useSearch()} />,
});
