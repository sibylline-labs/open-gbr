import { createFileRoute } from "@tanstack/react-router";
import { DevelopersPage } from "../components/DevelopersPage.tsx";
import { parseDevelopersSearch } from "../lib/developers.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/developers")({
  validateSearch: parseDevelopersSearch,
  head: () => routeHead("/developers"),
  component: () => <DevelopersPage search={Route.useSearch()} />,
});
