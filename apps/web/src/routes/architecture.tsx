import { createFileRoute } from "@tanstack/react-router";
import { Architecture } from "../components/Architecture.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/architecture")({
  head: () => routeHead("/architecture"),
  component: Architecture,
});
