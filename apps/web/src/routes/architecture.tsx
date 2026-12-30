import { createFileRoute } from "@tanstack/react-router";
import { Architecture } from "../components/Architecture.tsx";
import { pageHead } from "../lib/page-head.ts";

export const Route = createFileRoute("/architecture")({
  head: () =>
    pageHead({
      path: "/architecture",
      title: "Architecture | Open GBR",
      description:
        "How Open GBR fits together: five Cloudflare Workers, the checks on every boundary and the real-world walls it does not cross.",
    }),
  component: Architecture,
});
