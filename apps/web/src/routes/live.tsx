import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/live")({
  component: LivePage,
});

function LivePage() {
  return <OpenGbrApp view="live" />;
}
