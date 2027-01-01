import { createFileRoute } from "@tanstack/react-router";
import { OpenLetter } from "../components/OpenLetter.tsx";
import { routeHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/open-letter")({
  head: () => routeHead("/open-letter"),
  component: OpenLetter,
});
