import { createFileRoute } from "@tanstack/react-router";
import { Architecture } from "../components/Architecture.tsx";

export const Route = createFileRoute("/architecture")({
  head: () => ({ meta: [{ title: "Architecture | Open GBR" }] }),
  component: Architecture,
});
