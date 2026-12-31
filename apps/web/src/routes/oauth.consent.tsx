import { createFileRoute } from "@tanstack/react-router";
import { ConsentPage } from "../components/ConsentPage.tsx";
import { parseConsentSearch } from "../lib/consent.ts";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/oauth/consent")({
  validateSearch: parseConsentSearch,
  head: () => {
    const { meta, links } = pageHead({
      path: "/oauth/consent",
      title: "Sign in to an app | Open GBR",
      description: "Another app is asking to use your Open GBR account. See what it asks for, then allow it or refuse.",
    });
    return { meta: [...meta, { name: "robots", content: "noindex" }], links };
  },
  component: () => <ConsentPage request={Route.useSearch().request ?? ""} />,
});
