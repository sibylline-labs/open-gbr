import type { ReactNode } from "react";
import { cn } from "@/lib/sibylline-cn";

export interface PageProps {
  readonly title: string;
  readonly lead?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** A page of the shop: its heading, then its content. */
export const Page = ({ title, lead, className, children }: PageProps) => (
  <div className={cn("mx-auto max-w-site px-4 py-10 sm:px-6 lg:py-14", className)}>
    <h1 className="type-h2 text-ink">{title}</h1>
    {lead !== undefined && <p className="mt-3 max-w-copy text-lead text-ink-2">{lead}</p>}
    <div className="mt-8">{children}</div>
  </div>
);
