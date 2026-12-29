import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/")({
  component: HomePage,
});

function HomePage() {
  return <OpenGbrApp />;
}
