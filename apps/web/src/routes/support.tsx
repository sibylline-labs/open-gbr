import { createFileRoute } from "@tanstack/react-router";
import { SupportPage } from "../components/chat/SupportPage.tsx";
import { parseSupportSearch } from "../lib/chat-context.ts";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/support")({
  validateSearch: parseSupportSearch,
  head: () => routeHead("/support"),
  component: () => <SupportPage search={Route.useSearch()} />,
});
