import { createFileRoute } from "@tanstack/react-router";
import { DevelopersPage } from "../components/DevelopersPage.tsx";
import { parseDevelopersSearch } from "../lib/developers.ts";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/developers")({
  validateSearch: parseDevelopersSearch,
  head: () =>
    pageHead({
      path: "/developers",
      title: "Build on Open GBR | Open GBR",
      description: "Register an app to use UK train times and fares from your own site or server, with no shared key.",
    }),
  component: () => <DevelopersPage search={Route.useSearch()} />,
});
