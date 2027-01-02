import { Link } from "@tanstack/react-router";
import type { RouteContext } from "../../../../chat/src/contract.ts";
import { t } from "../../lib/i18n.ts";
import { useApp } from "../AppState.tsx";
import { Composer, Conversation } from "./Concierge.tsx";
import { Sheet } from "@/components/ui/sheet";

export interface HelpDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly route: RouteContext;
}

/** Loaded with every page and not on first use, so that it still opens in a tunnel. */
export function HelpDrawer({ open, onOpenChange, route }: HelpDrawerProps) {
  const { locale, isOffline } = useApp();
  const { from, to, date } = route;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => onOpenChange(next)}
      title={t(locale, "chat.title")}
      description={t(locale, "chat.lead")}
      closeLabel={t(locale, "chat.close")}
      // CUSTOM_STYLE: the conversation scrolls by itself between the title and the composer, so no button passes under either.
      className="w-[min(30rem,100vw)] overflow-hidden *:nth-2:min-h-0 *:nth-2:scroll-pb-8 *:nth-2:overflow-y-auto *:nth-2:overscroll-contain"
      footer={<Composer route={route} />}
    >
      <div className="grid gap-5">
        {!isOffline && (
          <Link
            to="/support"
            search={{ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(date ? { date } : {}) }}
            className="inline-flex min-h-11 items-center justify-self-start text-row"
          >
            {t(locale, "chat.fullPage")}
          </Link>
        )}
        <Conversation route={route} />
      </div>
    </Sheet>
  );
}
