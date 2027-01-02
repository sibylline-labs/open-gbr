import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { DELAY_REPAY_PAYOUTS, type DelayRepayPreference } from "../../../accounts/src/contract.ts";
import { delayRepayQuery, type Passenger, saveDelayRepay, vaultWriter } from "../lib/account.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";

const STARTING: DelayRepayPreference = { scheme: "dr15", autoClaim: false, payout: "original_method" };

/** Which Delay Repay threshold to look at, whether to claim, and how to be paid. */
export function SavedDelayRepay({ locale, passenger }: { readonly locale: Locale; readonly passenger: Passenger }) {
  const queryClient = useQueryClient();
  const { data: kept, error } = useQuery(delayRepayQuery);
  const action = useAction();
  const [draft, setDraft] = useState<DelayRepayPreference>(STARTING);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (kept !== undefined) setDraft(kept ?? STARTING);
  }, [kept]);

  const set = (change: Partial<DelayRepayPreference>) => {
    setSaved(false);
    setDraft((now) => ({ ...now, ...change }));
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const write = vaultWriter(queryClient, delayRepayQuery.queryKey);
    void action.run(async () => {
      if (!write(await saveDelayRepay(passenger, draft))) return;
      setSaved(true);
    });
  };

  return (
    <Card className="grid content-start gap-5" render={<section aria-labelledby="delay-heading" />}>
      <div>
        <h2 id="delay-heading" className="type-h3 text-ink">
          {t(locale, "saved.delay.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.delay.note")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      <form noValidate onSubmit={save} className="grid justify-items-start gap-4">
        <Field label={t(locale, "darwin.schemeLabel")} className="w-full">
          <SegmentedControl
            value={draft.scheme}
            onValueChange={(scheme) => set({ scheme })}
            options={[
              { value: "dr15", label: t(locale, "live.from15") },
              { value: "dr30", label: t(locale, "live.from30") },
            ]}
          />
        </Field>
        <Field label={t(locale, "saved.delay.payout")} className="w-full">
          <Select
            options={DELAY_REPAY_PAYOUTS.map((value) => ({ value, label: t(locale, `saved.delay.${value}`) }))}
            value={draft.payout}
            onValueChange={(payout) => set({ payout })}
          />
        </Field>
        <Checkbox
          label={t(locale, "saved.delay.auto")}
          description={t(locale, "saved.delay.autoNote")}
          checked={draft.autoClaim}
          onCheckedChange={(next) => set({ autoClaim: next === true })}
        />
        {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
        {saved && (
          <Status live tone="good">
            {t(locale, "saved.delay.saved")}
          </Status>
        )}
        <Button type="submit" disabled={action.busy}>
          {t(locale, "saved.delay.save")}
        </Button>
      </form>
    </Card>
  );
}
