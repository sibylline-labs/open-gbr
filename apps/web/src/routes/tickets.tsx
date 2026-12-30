import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/tickets")({
  component: TicketsPage,
});

function TicketsPage() {
  return <OpenGbrApp view="tickets" />;
}
