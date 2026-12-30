import { Trash2 } from "lucide-react";
import type { CachedOfflineTicket } from "../lib/pwa-wallet.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet } from "@/components/ui/sheet";

export interface OfflineWalletDrawerProps {
  readonly locale: Locale;
  readonly open: boolean;
  readonly tickets: readonly CachedOfflineTicket[];
  readonly onClose: () => void;
  readonly onClear: () => void;
}

export function OfflineWalletDrawer({
  locale,
  open,
  tickets,
  onClose,
  onClear,
}: OfflineWalletDrawerProps) {
  return (
    <Sheet
      open={open}
      title={t(locale, "wallet.title")}
      closeLabel={t(locale, "wallet.close")}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      footer={
        tickets.length > 0 ? (
          <Button variant="danger" onClick={onClear} className="w-full">
            <Trash2 aria-hidden="true" className="h-4 w-4" />
            {t(locale, "wallet.clear")}
          </Button>
        ) : undefined
      }
    >
      {tickets.length === 0 ? (
        <p className="text-row text-ink-2">{t(locale, "wallet.empty")}</p>
      ) : (
        <ul className="space-y-3">
          {tickets.map((ticket) => (
            <Card key={ticket.utn} on="band" render={<li />} className="p-4 sm:p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">{ticket.corridorLabel}</span>
                <span className="font-mono text-ui font-semibold tabular-nums text-accent">
                  {ticket.fareDisplay}
                </span>
              </div>
              <div className="mt-1 font-mono text-micro text-ink-2">UTN: {ticket.utn}</div>
              <div className="mt-2 font-mono text-micro text-danger">{ticket.watermark}</div>
            </Card>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
