import { createFileRoute } from "@tanstack/react-router";
import { CeremonyPage } from "../components/CeremonyPage.tsx";
import { parseCeremonySearch } from "../lib/checkout.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/ceremony")({
  validateSearch: parseCeremonySearch,
  head: () => {
    const { meta, links } = routeHead("/ceremony");
    return { meta: [...meta, { name: "robots", content: "noindex" }], links };
  },
  component: () => <CeremonyPage intent={Route.useSearch().intent ?? null} />,
});
