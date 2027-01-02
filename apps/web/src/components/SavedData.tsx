import { Download, Trash2 } from "lucide-react";
import { useState } from "react";
import { ApiError } from "../lib/api.ts";
import { deleteAccount, EXPORT_PATH, type Passenger } from "../lib/account.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export interface SavedDataProps {
  readonly locale: Locale;
  readonly passenger: Passenger;
  /** The account is gone. */
  readonly onDeleted: () => Promise<unknown>;
  /** Ends the session, so that signing in again makes it a fresh one. */
  readonly onSignInAgain: () => void;
}

/** A passenger's right to a copy of what is held about them, and to have it deleted. */
export function SavedData({ locale, passenger, onDeleted, onSignInAgain }: SavedDataProps) {
  const deleting = useAction();
  const [confirming, setConfirming] = useState(false);
  const stale = deleting.refusal instanceof ApiError && deleting.refusal.code === "reauth_required";

  return (
    <Card className="grid content-start gap-5 lg:col-span-2" render={<section aria-labelledby="data-heading" />}>
      <div>
        <h2 id="data-heading" className="type-h3 text-ink">
          {t(locale, "saved.data.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.data.note")}</p>
      </div>
      <a href={EXPORT_PATH} download="open-gbr-account-export.json" className={`${buttonVariants()} justify-self-start`}>
        <Download aria-hidden="true" />
        {t(locale, "saved.data.export")}
      </a>
      <div className="grid justify-items-start gap-4 border-t border-hairline pt-5">
        {!confirming ? (
          <Button onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden="true" />
            {t(locale, "saved.data.delete")}
          </Button>
        ) : (
          <div role="group" aria-labelledby="delete-heading" className="grid justify-items-start gap-4">
            <h3 id="delete-heading" tabIndex={-1} ref={(node) => node?.focus()} className="text-row font-semibold text-ink">
              {t(locale, "saved.data.confirmHeading")}
            </h3>
            <p className="text-row text-ink-2">{t(locale, "saved.data.confirmNote")}</p>
            {deleting.refusal !== null && (
              <Problem locale={locale} error={deleting.refusal}>
                {stale && (
                  <Button size="sm" onClick={onSignInAgain} className="justify-self-start">
                    {t(locale, "account.signInAgain")}
                  </Button>
                )}
              </Problem>
            )}
            <div className="flex flex-wrap gap-3">
              <Button variant="danger" disabled={deleting.busy} onClick={() => void deleting.run(async () => { await deleteAccount(passenger); await onDeleted(); })}>
                <Trash2 aria-hidden="true" />
                {t(locale, "saved.data.confirm")}
              </Button>
              <Button
                disabled={deleting.busy}
                onClick={() => {
                  deleting.clear();
                  setConfirming(false);
                }}
              >
                {t(locale, "saved.data.keep")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
