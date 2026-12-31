import { type FormEvent, useState } from "react";
import type { AppDetails } from "../../../clients/src/contract.ts";
import { type AppDraft, draftOf, type DraftErrors, EMPTY_DRAFT, readDraft } from "../lib/developers.ts";
import { t, type Locale, type TranslationKey } from "../lib/i18n.ts";
import { SITE_ORIGIN } from "../lib/page-head.ts";
import { Problem } from "./Problem.tsx";
import type { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";

export interface DeveloperAppFormProps {
  readonly locale: Locale;
  /** The app to change. Without one, the form registers a new app. */
  readonly details?: AppDetails;
  readonly contactEmail?: string;
  readonly action: ReturnType<typeof useAction>;
  readonly onSend: (details: AppDetails) => Promise<unknown>;
  readonly onCancel?: () => void;
}

/** What a builder says of an app. An app keeps the kind it was registered as. */
export function DeveloperAppForm({ locale, details, contactEmail = "", action, onSend, onCancel }: DeveloperAppFormProps) {
  const [draft, setDraft] = useState<AppDraft>(() => (details ? draftOf(details) : { ...EMPTY_DRAFT, contactEmail }));
  const [errors, setErrors] = useState<DraftErrors>({});
  const set = (change: Partial<AppDraft>) => {
    setDraft((now) => ({ ...now, ...change }));
    setErrors((now) => Object.fromEntries(Object.entries(now).filter(([field]) => !(field in change))));
    action.clear();
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    const read = readDraft(draft);
    if ("errors" in read) {
      setErrors(read.errors);
      return;
    }
    setErrors({});
    void action.run(() => onSend(read.details));
  };
  /** The label and what a field needs, in the reader's language. */
  const field = (name: keyof AppDraft, label: TranslationKey, note: TranslationKey) => ({
    label: t(locale, label),
    description: t(locale, note, { issuer: SITE_ORIGIN }),
    error: errors[name] && t(locale, errors[name]),
    className: "w-full",
  });
  const typed = (name: Exclude<keyof AppDraft, "mode" | "proof">) => ({
    value: draft[name],
    autoComplete: "off",
    spellCheck: false,
    onChange: (event: { readonly currentTarget: { readonly value: string } }) => set({ [name]: event.currentTarget.value }),
  });

  return (
    <form noValidate onSubmit={send} className="grid justify-items-start gap-5">
      <Field {...field("name", "developers.name", "developers.nameNote")}>
        <Input {...typed("name")} maxLength={64} />
      </Field>
      <Field {...field("contactEmail", "developers.contact", details ? "developers.moveNote" : "developers.contactNote")}>
        <Input {...typed("contactEmail")} type="email" autoComplete="email" maxLength={254} />
      </Field>
      {details === undefined && (
        <Field {...field("mode", "developers.kind", "developers.kindNote")}>
          <SegmentedControl
            value={draft.mode}
            onValueChange={(mode) => set({ mode })}
            options={[
              { value: "spa", label: t(locale, "developers.spa") },
              { value: "bff", label: t(locale, "developers.bff") },
            ]}
          />
        </Field>
      )}
      {draft.mode === "spa" ? (
        <>
          <Field {...field("origins", "developers.origins", "developers.originsNote")}>
            <Textarea rows={7} {...typed("origins")} className="font-mono" />
          </Field>
          <Field {...field("redirectUris", "developers.redirects", "developers.redirectsNote")}>
            <Textarea rows={7} {...typed("redirectUris")} className="font-mono" />
          </Field>
        </>
      ) : (
        <>
          <Field label={t(locale, "developers.proof")} className="w-full">
            <SegmentedControl
              value={draft.proof}
              onValueChange={(proof) => set({ proof })}
              options={[
                { value: "jwk", label: t(locale, "developers.proofKey") },
                { value: "oidc", label: t(locale, "developers.proofOidc") },
              ]}
            />
          </Field>
          {draft.proof === "jwk" ? (
            <>
              <Field {...field("key", "developers.key", "developers.keyNote")}>
                <Textarea rows={7} {...typed("key")} className="font-mono" />
              </Field>
              <Field {...field("nextKey", "developers.nextKey", "developers.nextKeyNote")}>
                <Textarea rows={7} {...typed("nextKey")} className="font-mono" />
              </Field>
            </>
          ) : (
            <>
              <Field {...field("jwksUri", "developers.jwksUri", "developers.jwksNote")}>
                <Input {...typed("jwksUri")} inputMode="url" maxLength={512} />
              </Field>
              <Field {...field("issuer", "developers.issuer", "developers.issuerNote")}>
                <Input {...typed("issuer")} inputMode="url" maxLength={512} />
              </Field>
              <Field {...field("subject", "developers.subject", "developers.subjectNote")}>
                <Input {...typed("subject")} maxLength={255} />
              </Field>
              <Field {...field("audience", "developers.audience", "developers.audienceNote")}>
                <Input {...typed("audience")} maxLength={255} />
              </Field>
            </>
          )}
        </>
      )}
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant={details ? "secondary" : "primary"} disabled={action.busy}>
          {t(locale, details ? "developers.save" : "developers.register")}
        </Button>
        {onCancel && (
          <Button variant="ghost" disabled={action.busy} onClick={onCancel}>
            {t(locale, "developers.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}
