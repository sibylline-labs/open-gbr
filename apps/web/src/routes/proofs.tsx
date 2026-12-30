import { createFileRoute } from "@tanstack/react-router";
import { Proofs } from "../components/Proofs.tsx";

export const Route = createFileRoute("/proofs")({
  head: () => ({ meta: [{ title: "Proofs | Open GBR" }] }),
  component: Proofs,
});
