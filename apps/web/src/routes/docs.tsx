import { createFileRoute } from "@tanstack/react-router";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";

export const Route = createFileRoute("/docs")({
  component: DocsPage,
});

function DocsPage() {
  return <OpenGbrApp view="docs" />;
}
