import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/proofs")({
  component: ProofsPage,
});

function ProofsPage() {
  return <OpenGbrApp view="proofs" />;
}
