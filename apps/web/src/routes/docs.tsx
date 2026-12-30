import { createFileRoute } from "@tanstack/react-router";
import { Docs } from "../components/Docs.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/docs")({
  head: () =>
    pageHead({
      path: "/docs",
      title: "Developer guide | Open GBR",
      description:
        "Run Open GBR yourself, call its rail API and connect an AI agent over MCP. MIT-licensed and open source.",
    }),
  component: Docs,
});
