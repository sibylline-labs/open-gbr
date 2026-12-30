import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/architecture")({
  component: ArchitecturePage,
});

function ArchitecturePage() {
  return <OpenGbrApp view="architecture" />;
}
