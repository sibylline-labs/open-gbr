import { Trash2, X } from "lucide-react";
import type { CachedOfflineTicket } from "../lib/pwa-wallet.ts";
import { t, type Locale } from "../lib/i18n.ts";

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
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallet-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-end bg-teal/45 p-4 backdrop-blur-xs"
    >
      <div className="reg-paper flex max-h-[90vh] w-full max-w-md flex-col rounded-xl border border-hairline-strong bg-panel p-6 shadow-panel">
        <div className="flex items-center justify-between gap-3 border-b border-hairline pb-4">
          <h2 id="wallet-dialog-title" className="font-display text-h3 text-ink">
            {t(locale, "wallet.title")}
          </h2>
          <button
            type="button"
            aria-label={t(locale, "wallet.close")}
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-hairline-strong bg-ground text-ink hover:bg-sunken"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex-1 overflow-y-auto">
          {tickets.length === 0 ? (
            <p className="text-ui text-ink-2">{t(locale, "wallet.empty")}</p>
          ) : (
            <ul className="space-y-3">
              {tickets.map((ticket) => (
                <li
                  key={ticket.utn}
                  className="reg-teal rounded-xl border border-hairline-strong p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{ticket.corridorLabel}</span>
                    <span className="font-mono text-ui font-semibold tabular-nums text-gold">
                      {ticket.fareDisplay}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-micro text-ink-2">
                    UTN: {ticket.utn}
                  </div>
                  <div className="mt-2 font-mono text-micro text-danger">
                    {ticket.watermark}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {tickets.length > 0 ? (
          <div className="mt-4 border-t border-hairline pt-4">
            <button
              type="button"
              onClick={onClear}
              className="btn-secondary w-full text-danger"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
              <span>{t(locale, "wallet.clear")}</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
