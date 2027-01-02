import { CloudUpload } from "lucide-react";
import { useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

/** Offers a signed-in passenger the tickets this device holds that their account does not, and keeps them in one press. */
export function SaveTickets({ locale }: { readonly locale: Locale }) {
  const { unsaved, saveToAccount } = useApp();
  const [state, setState] = useState<{ readonly busy: boolean; readonly refusal: unknown; readonly done: boolean }>({
    busy: false,
    refusal: null,
    done: false,
  });
  const save = async () => {
    setState({ busy: true, refusal: null, done: false });
    try {
      await saveToAccount();
      setState({ busy: false, refusal: null, done: true });
    } catch (reason) {
      setState({ busy: false, refusal: reason, done: false });
    }
  };
  if (unsaved === 0 && !state.done) return null;
  return (
    <Card className="mb-6">
      <div className="grid justify-items-start gap-4">
        <div>
          <h2 className="type-h3 text-ink">{t(locale, "wallet.saveHeading")}</h2>
          {unsaved > 0 && <p className="mt-1 text-row text-ink-2">{t(locale, "wallet.saveNote", { count: unsaved })}</p>}
        </div>
        {state.refusal !== null && <Problem locale={locale} error={state.refusal} />}
        {state.done && unsaved === 0 && (
          <Status live tone="good">
            {t(locale, "wallet.saved")}
          </Status>
        )}
        {unsaved > 0 && (
          <Button variant="primary" disabled={state.busy} onClick={() => void save()}>
            <CloudUpload aria-hidden="true" />
            {t(locale, "wallet.save")}
          </Button>
        )}
      </div>
    </Card>
  );
}
