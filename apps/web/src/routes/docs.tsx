import { createFileRoute } from "@tanstack/react-router";
import { Docs } from "../components/Docs.tsx";

export const Route = createFileRoute("/docs")({
  head: () => ({ meta: [{ title: "Developer guide | Open GBR" }] }),
  component: Docs,
});
