import { createFileRoute } from "@tanstack/react-router";
import { AccountPage } from "../components/AccountPage.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/account")({
  head: () =>
    pageHead({
      path: "/account",
      title: "Your account | Open GBR",
      description: "Sign in or create an account with a passkey: no password, and no name or email address to give.",
    }),
  component: AccountPage,
});
