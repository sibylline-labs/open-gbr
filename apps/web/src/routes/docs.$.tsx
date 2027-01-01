import { createFileRoute } from "@tanstack/react-router";
import { DocsShell } from "../components/docs/DocsShell.tsx";
import { NotFound } from "../components/NotFound.tsx";
import { docRouteHead, getDocPageBySplat } from "../lib/docs/registry.ts";

const readSplat = (params: { readonly _splat?: string | undefined }): string | undefined => {
  const key = "_splat" as const;
  return params[key];
};

export const Route = createFileRoute("/docs/$")({
  head: ({ params }) => docRouteHead(getDocPageBySplat(readSplat(params))),
  component: DocsChildPage,
});

function DocsChildPage() {
  const page = getDocPageBySplat(readSplat(Route.useParams()));
  if (!page) return <NotFound />;
  return <DocsShell page={page} />;
}
