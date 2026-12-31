import { createFileRoute } from "@tanstack/react-router";
import { ConsentPage } from "../components/ConsentPage.tsx";
import { parseConsentSearch } from "../lib/consent.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/oauth/consent")({
  validateSearch: parseConsentSearch,
  head: () => {
    const { meta, links } = routeHead("/oauth/consent");
    return { meta: [...meta, { name: "robots", content: "noindex" }], links };
  },
  component: () => <ConsentPage request={Route.useSearch().request ?? ""} />,
});
