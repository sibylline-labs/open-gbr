import { useEffect, useMemo } from "react";
import { routeContext, type SupportSearch } from "../../lib/chat-context.ts";
import { t } from "../../lib/i18n.ts";
import { usePendingOrders } from "../../lib/orders.ts";
import { useApp } from "../AppState.tsx";
import { Page } from "../Page.tsx";
import { Composer, Conversation } from "./Concierge.tsx";
import { useConcierge } from "./ConciergeState.tsx";

/** The same conversation as the drawer, with a page to itself. */
export function SupportPage({ search }: { readonly search: SupportSearch }) {
  const { locale, tickets } = useApp();
  const { turns } = useConcierge();
  const pendingOrders = usePendingOrders();
  const route = useMemo(() => routeContext("/support", { ...search }, tickets, pendingOrders), [search, tickets, pendingOrders]);
  // A reload clears the in-memory conversation; reset scroll so browser restoration never lands in the footer.
  useEffect(() => {
    if (turns.length === 0) window.scrollTo(0, 0);
  }, [turns.length]);
  return (
    <Page title={t(locale, "chat.title")} lead={t(locale, "chat.lead")} className="max-w-3xl">
      <Conversation route={route} />
      <div className="sticky bottom-0 z-10 mt-6 border-t border-hairline-strong bg-ground py-4">
        <Composer route={route} />
      </div>
    </Page>
  );
}
