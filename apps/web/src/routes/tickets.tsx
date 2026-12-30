import { createFileRoute } from "@tanstack/react-router";
import { WalletPage } from "../components/WalletPage.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/tickets")({
  head: () =>
    pageHead({
      path: "/tickets",
      title: "My tickets | Open GBR",
      description:
        "Your saved test eTickets, ready to open offline, with a PDF, an Apple Wallet pass and Delay Repay claims.",
    }),
  component: WalletPage,
});
