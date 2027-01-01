import { createFileRoute } from "@tanstack/react-router";
import { Docs } from "../components/Docs.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/docs/")({
  head: () => routeHead("/docs"),
  component: Docs,
});
