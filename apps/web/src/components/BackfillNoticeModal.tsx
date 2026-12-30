import { X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";

export const BACKFILL_DISMISSED_KEY = "open-gbr:backfill-notice-dismissed:v1";

function isBackfillDismissed(): boolean {
  try {
    return window.localStorage.getItem(BACKFILL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function markBackfillDismissed(): void {
  try {
    window.localStorage.setItem(BACKFILL_DISMISSED_KEY, "1");
  } catch {
    // Storage blocked: dismissal lasts for this page only.
  }
}

/** One-time dismissible notice explaining that National Rail data is still being backfilled. */
export function BackfillNoticeModal() {
  const { locale } = useApp();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isBackfillDismissed()) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    }
  }, []);

  const dismiss = useCallback(() => {
    markBackfillDismissed();
    setOpen(false);
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous && previous.isConnected && previous !== document.body) {
      previous.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    confirmRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>("button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])")];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, dismiss]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md rounded-sm border border-hairline-strong bg-ground text-ink shadow-lift"
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline-strong py-3 pr-3 pl-5">
          <div className="py-2">
            <h2 id={titleId} className="type-h3 text-ink">
              {t(locale, "backfill.title")}
            </h2>
          </div>
          <Button variant="ghost" size="icon" aria-label={t(locale, "backfill.close")} onClick={dismiss}>
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="px-5 py-4">
          <p id={descriptionId} className="type-ui text-ink-2">
            {t(locale, "backfill.body")}
          </p>
        </div>
        <div className="flex justify-end border-t border-hairline-strong px-5 py-3">
          <Button ref={confirmRef} variant="primary" size="md" onClick={dismiss}>
            {t(locale, "backfill.dismiss")}
          </Button>
        </div>
      </div>
    </div>
  );
}
