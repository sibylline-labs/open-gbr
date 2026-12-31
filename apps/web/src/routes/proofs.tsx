import { createFileRoute } from "@tanstack/react-router";
import { Proofs } from "../components/Proofs.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/proofs")({
  head: () => routeHead("/proofs"),
  component: Proofs,
});
