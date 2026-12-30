import { createFileRoute } from "@tanstack/react-router";
import { WalletPage } from "../components/WalletPage.tsx";

export const Route = createFileRoute("/tickets")({
  head: () => ({ meta: [{ title: "My tickets | Open GBR" }] }),
  component: WalletPage,
});
