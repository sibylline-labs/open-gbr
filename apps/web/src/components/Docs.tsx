import { getDocPage } from "../lib/docs/registry.ts";
import { DocsShell } from "./docs/DocsShell.tsx";
import { NotFound } from "./NotFound.tsx";

export function Docs() {
  const page = getDocPage("/docs");
  if (!page) return <NotFound />;
  return <DocsShell page={page} />;
}
