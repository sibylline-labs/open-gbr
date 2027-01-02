import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { ASSIST_NOTES_MAX, type AssistProfile } from "../../../accounts/src/contract.ts";
import { assistProfileQuery, ASSIST_CONSENT_VERSION, type Passenger, recordConsent, saveAssistProfile, sessionCheck, vaultWriter } from "../lib/account.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Status } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";

const EMPTY: AssistProfile = { wheelchair: false, rampNeeded: false, visualAid: false, hearingAid: false, notes: "" };

/**
 * What a passenger needs at the station. It is health data, so it is kept only after the passenger agrees, and agreeing is
 * a record of its own. Withdrawing deletes it.
 */
export function SavedAssist({ locale, passenger }: { readonly locale: Locale; readonly passenger: Passenger }) {
  const queryClient = useQueryClient();
  const { data: kept, error } = useQuery(assistProfileQuery);
  const action = useAction();
  // Only what the passenger has changed is held here. Everything else shows what is kept, so the first read, or another
  // tab's change, never replaces what they have typed or ticked.
  const [edits, setEdits] = useState<Partial<AssistProfile>>({});
  const [agreedEdit, setAgreedEdit] = useState<boolean | null>(null);
  const [checked, setChecked] = useState(false);
  const [outcome, setOutcome] = useState<"saved" | "withdrawn" | null>(null);
  const draft: AssistProfile = { ...(kept ?? EMPTY), ...edits };
  const agreed = agreedEdit ?? (kept !== null && kept !== undefined);

  const set = <K extends keyof AssistProfile>(key: K, value: AssistProfile[K]) => {
    setOutcome(null);
    setEdits((now) => ({ ...now, [key]: value }));
  };
  const settle = () => {
    setEdits({});
    setAgreedEdit(null);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    setOutcome(null);
    if (!agreed) return;
    const write = vaultWriter(queryClient, assistProfileQuery.queryKey);
    const stillSignedIn = sessionCheck(queryClient);
    void action.run(async () => {
      // Agreeing is recorded first: the vault refuses the needs without it.
      if (kept === null || kept === undefined) {
        await recordConsent(passenger, { purpose: "assist_profile", action: "granted", documentVersion: ASSIST_CONSENT_VERSION });
        // The next passenger may be signed in by now, and these needs would replace theirs.
        if (!(await stillSignedIn())) return;
      }
      if (!write(await saveAssistProfile(passenger, draft))) return;
      settle();
      setOutcome("saved");
    });
  };
  const withdraw = () => {
    setOutcome(null);
    const write = vaultWriter(queryClient, assistProfileQuery.queryKey);
    void action.run(async () => {
      await recordConsent(passenger, { purpose: "assist_profile", action: "withdrawn", documentVersion: ASSIST_CONSENT_VERSION });
      if (!write(null)) return;
      settle();
      setChecked(false);
      setOutcome("withdrawn");
    });
  };

  return (
    <Card className="grid content-start gap-5" render={<section aria-labelledby="assist-heading" />}>
      <div>
        <h2 id="assist-heading" className="type-h3 text-ink">
          {t(locale, "saved.assist.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.assist.note")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      <form noValidate onSubmit={save} className="grid justify-items-start gap-3">
        <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
          <legend className="sr-only">{t(locale, "saved.assist.heading")}</legend>
          <Checkbox label={t(locale, "saved.assist.wheelchair")} checked={draft.wheelchair} onCheckedChange={(next) => set("wheelchair", next === true)} />
          <Checkbox label={t(locale, "saved.assist.ramp")} checked={draft.rampNeeded} onCheckedChange={(next) => set("rampNeeded", next === true)} />
          <Checkbox label={t(locale, "saved.assist.visual")} checked={draft.visualAid} onCheckedChange={(next) => set("visualAid", next === true)} />
          <Checkbox label={t(locale, "saved.assist.hearing")} checked={draft.hearingAid} onCheckedChange={(next) => set("hearingAid", next === true)} />
        </fieldset>
        <Field label={t(locale, "saved.assist.notes")} description={t(locale, "saved.assist.notesNote")} className="w-full">
          <Textarea
            maxLength={ASSIST_NOTES_MAX}
            value={draft.notes}
            onChange={(e) => set("notes", e.currentTarget.value.replace(/\p{Cc}/gu, " "))}
          />
        </Field>
        <Checkbox
          label={t(locale, "saved.assist.consent")}
          checked={agreed}
          onCheckedChange={(next) => setAgreedEdit(next === true)}
          {...(checked && !agreed ? { "aria-invalid": true } : {})}
        />
        {checked && !agreed && <Status tone="bad">{t(locale, "saved.assist.consentNeeded")}</Status>}
        {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
        {outcome !== null && (
          <Status live tone="good">
            {t(locale, outcome === "saved" ? "saved.assist.saved" : "saved.assist.withdrawn")}
          </Status>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={action.busy}>
            {t(locale, "saved.assist.save")}
          </Button>
          {kept !== null && kept !== undefined && (
            <Button disabled={action.busy} onClick={withdraw}>
              {t(locale, "saved.assist.withdraw")}
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
