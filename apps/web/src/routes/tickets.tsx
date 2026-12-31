import { createFileRoute } from "@tanstack/react-router";
import { WalletPage } from "../components/WalletPage.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/tickets")({
  head: () => routeHead("/tickets"),
  component: WalletPage,
});
