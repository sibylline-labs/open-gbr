import { createFileRoute } from "@tanstack/react-router";
import { Live } from "../components/Live.tsx";
import { parseLiveSearch } from "../lib/live-search.ts";

export const Route = createFileRoute("/live")({
  validateSearch: parseLiveSearch,
  head: () => ({ meta: [{ title: "Live trains | Open GBR" }] }),
  component: () => <Live search={Route.useSearch()} />,
});
