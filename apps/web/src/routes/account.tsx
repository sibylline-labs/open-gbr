import { createFileRoute } from "@tanstack/react-router";
import { AccountPage } from "../components/AccountPage.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/account")({
  head: () => routeHead("/account"),
  component: AccountPage,
});
