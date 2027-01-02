import { type ReactNode, useEffect } from "react";
import { t } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";
import { cn } from "@/lib/sibylline-cn";
import { Status } from "@/components/ui/status";

export interface PageProps {
  readonly title: string;
  readonly lead?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** A page of the shop: its heading, then its content. It says so when what it showed was another passenger's. */
export function Page({ title, lead, className, children }: PageProps) {
  const { locale, replaced, forgetReplaced } = useApp();
  // The next page the passenger opens shows the right account from the start.
  useEffect(() => forgetReplaced, [forgetReplaced]);
  return (
    <div className={cn("mx-auto max-w-site px-4 py-10 sm:px-6 lg:py-14", className)}>
      <h1 className="type-h2 text-ink">{title}</h1>
      {lead !== undefined && <p className="mt-3 max-w-copy text-lead text-ink-2">{lead}</p>}
      <div className="mt-8">
        {replaced && (
          <Status live tone="ask" className="mb-6">
            {t(locale, "refusal.passenger_changed")}
          </Status>
        )}
        {children}
      </div>
    </div>
  );
}
