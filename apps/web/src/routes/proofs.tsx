import { createFileRoute } from "@tanstack/react-router";
import { Proofs } from "../components/Proofs.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/proofs")({
  head: () =>
    pageHead({
      path: "/proofs",
      title: "Proofs | Open GBR",
      description:
        "Inspect an RSPS3001 test barcode, run simulated ticket attacks in your browser and see how each one is blocked.",
    }),
  component: Proofs,
});
