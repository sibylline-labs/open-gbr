import { useQueryClient } from "@tanstack/react-query";
import { Mail, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { AppDetails, BuilderApp } from "../../../clients/src/contract.ts";
import type { Passenger } from "../lib/account.ts";
import { appShower, deleteApp, setupPrompt, startContact, updateApp, verifyContact } from "../lib/developers.ts";
import { t, type Locale, type TranslationKey } from "../lib/i18n.ts";
import { DeveloperAppForm } from "./DeveloperAppForm.tsx";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

/** Turns an action into one for the passenger the page is showing. */
export type Guard = (action: (passenger: Passenger) => Promise<unknown>) => () => Promise<unknown>;

const TONES = { pending_contact: "ask", active: "good", suspended: "bad" } as const;

/** One function for all, because React calls a ref again whenever it is given a new one. */
const takeFocus = (node: HTMLElement | null) => node?.focus();

const Fact = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="grid gap-x-6 gap-y-0.5 py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
    <dt className="text-ui text-ink-2">{label}</dt>
    <dd className="grid gap-1 text-row wrap-anywhere text-ink">{children}</dd>
  </div>
);

const Lines = ({ of }: { readonly of: readonly string[] }) => of.map((line) => <span key={line} className="font-mono text-code">{line}</span>);

function Facts({ locale, clientId, details }: { readonly locale: Locale; readonly clientId: string; readonly details: AppDetails }) {
  const label = (key: TranslationKey) => t(locale, key);
  return (
    <dl className="divide-y divide-hairline border-y border-hairline">
      <Fact label={label("developers.id")}>
        <Lines of={[clientId]} />
      </Fact>
      <Fact label={label("developers.kind")}>{label(`developers.${details.mode}`)}</Fact>
      <Fact label={label("developers.contact")}>{details.contactEmail}</Fact>
      {details.mode === "spa" ? (
        <>
          <Fact label={label("developers.origins")}>
            <Lines of={details.origins} />
          </Fact>
          <Fact label={label("developers.redirects")}>
            <Lines of={details.redirectUris} />
          </Fact>
        </>
      ) : details.auth.kind === "jwk" ? (
        <Fact label={label("developers.keys")}>
          <Lines of={details.auth.keys.map(({ kid = "" }) => kid)} />
        </Fact>
      ) : (
        <Fact label={label("developers.platform")}>
          <Lines of={[details.auth.issuer, details.auth.subject, ...(details.auth.audience === undefined ? [] : [details.auth.audience])]} />
        </Fact>
      )}
    </dl>
  );
}

interface PartProps {
  readonly locale: Locale;
  readonly app: BuilderApp;
  readonly guard: Guard;
}

/** Sends the code to the contact address and takes it back. */
function ConfirmContact({ locale, app: { clientId, details }, guard }: PartProps) {
  const queryClient = useQueryClient();
  const action = useAction();
  const [sent, setSent] = useState<{ readonly devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [invalid, setInvalid] = useState(false);
  const send = () => void action.run(guard(async (passenger) => setSent(await startContact(passenger, clientId))));
  const verify = (event: FormEvent) => {
    event.preventDefault();
    setInvalid(code.length !== 6);
    if (code.length !== 6) return;
    void action.run(
      guard(async (passenger) => {
        const show = appShower(queryClient);
        show(clientId, await verifyContact(passenger, clientId, code));
      }),
    );
  };
  return (
    <form noValidate onSubmit={verify} className="grid justify-items-start gap-4">
      <h4 className="text-row font-semibold text-ink">{t(locale, "developers.confirmHeading")}</h4>
      <p className="text-row wrap-anywhere text-ink-2">{t(locale, "developers.confirmNote", { email: details.contactEmail })}</p>
      {sent !== null && (
        <Field
          label={t(locale, "account.code")}
          description={
            sent.devCode === undefined ? t(locale, "account.codeNote") : t(locale, "account.codeNoteDev", { code: sent.devCode })
          }
          error={invalid ? t(locale, "account.codeNeeded") : undefined}
          className="w-full"
        >
          <Input
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => {
              setCode(event.currentTarget.value.replace(/\D/g, ""));
              setInvalid(false);
              action.clear();
            }}
            className="font-mono tabular-nums"
          />
        </Field>
      )}
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      <div className="flex flex-wrap gap-3">
        {sent !== null && (
          <Button type="submit" disabled={action.busy}>
            {t(locale, "developers.useCode")}
          </Button>
        )}
        <Button variant={sent === null ? "secondary" : "ghost"} disabled={action.busy} onClick={send}>
          <Mail aria-hidden="true" />
          {t(locale, sent === null ? "developers.sendCode" : "developers.sendAgain")}
        </Button>
      </div>
    </form>
  );
}

interface DeleteAppProps extends PartProps {
  readonly onDeleted: () => void;
  readonly onKeep: () => void;
}

function DeleteApp({ locale, app: { clientId, details }, guard, onDeleted, onKeep }: DeleteAppProps) {
  const queryClient = useQueryClient();
  const action = useAction();
  const heading = `delete-${clientId}`;
  const erase = async (passenger: Passenger) => {
    const show = appShower(queryClient);
    await deleteApp(passenger, clientId);
    if (show(clientId, null)) onDeleted();
  };
  return (
    <div role="group" aria-labelledby={heading} className="grid justify-items-start gap-4">
      <h4 id={heading} tabIndex={-1} ref={takeFocus} className="text-row font-semibold wrap-anywhere text-ink">
        {t(locale, "developers.deleteHeading", { name: details.name })}
      </h4>
      <p className="text-row text-ink-2">{t(locale, "developers.deleteNote")}</p>
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      <div className="flex flex-wrap gap-3">
        <Button variant="danger" disabled={action.busy} onClick={() => void action.run(guard(erase))}>
          <Trash2 aria-hidden="true" />
          {t(locale, "developers.deleteYes")}
        </Button>
        <Button disabled={action.busy} onClick={onKeep}>
          {t(locale, "developers.keep")}
        </Button>
      </div>
    </div>
  );
}

export interface DeveloperAppProps extends PartProps {
  /** Whether it was registered a moment ago, so that the reader is taken to it. */
  readonly fresh: boolean;
  /** Whether GitHub is linked where that is needed. Without it an app can only be deleted. */
  readonly mayChange: boolean;
  readonly onDeleted: () => void;
}

/** One app: where it stands, what was said of it, and what can be done with it. */
export function DeveloperApp({ locale, app, guard, fresh, mayChange, onDeleted }: DeveloperAppProps) {
  const queryClient = useQueryClient();
  const changing = useAction();
  const [open, setOpen] = useState<"change" | "delete" | null>(null);
  const [saved, setSaved] = useState(false);
  const { clientId, status, details } = app;
  const heading = `app-${clientId}`;
  const named = { name: details.name };
  const show = (next: "change" | "delete" | null) => {
    changing.clear();
    setSaved(false);
    setOpen(next);
  };

  return (
    <Card render={<article aria-labelledby={heading} />} className="grid content-start gap-5">
      <div className="grid gap-2">
        <h3 id={heading} tabIndex={-1} ref={fresh ? takeFocus : undefined} className="type-h3 wrap-anywhere text-ink">
          {details.name}
        </h3>
        <Status live tone={TONES[status]}>
          {t(locale, `developers.${status}`)}
        </Status>
      </div>
      {open === "change" ? (
        <DeveloperAppForm
          locale={locale}
          details={details}
          action={changing}
          onCancel={() => show(null)}
          onSend={(next) =>
            guard(async (passenger) => {
              const showIt = appShower(queryClient);
              if (!showIt(clientId, await updateApp(passenger, clientId, next))) return;
              show(null);
              setSaved(true);
              document.getElementById(heading)?.focus();
            })()
          }
        />
      ) : (
        <>
          {fresh && status === "pending_contact" && <p className="text-row text-ink-2">{t(locale, "developers.registered")}</p>}
          {saved && (
            <Status live tone="good">
              {t(locale, "developers.saved")}
            </Status>
          )}
          {status === "pending_contact" && mayChange && <ConfirmContact key={details.contactEmail} locale={locale} app={app} guard={guard} />}
          <Facts locale={locale} clientId={clientId} details={details} />
          <div className="grid justify-items-start gap-2">
            <CopyButton text={setupPrompt(app)} doneLabel={t(locale, "copy.done")} refusedLabel={t(locale, "copy.refused")}>
              {t(locale, "developers.prompt")}
            </CopyButton>
            <p className="text-ui text-ink-2">{t(locale, "developers.promptNote")}</p>
          </div>
          {open === "delete" ? (
            <DeleteApp locale={locale} app={app} guard={guard} onDeleted={onDeleted} onKeep={() => show(null)} />
          ) : (
            <div className="flex flex-wrap gap-3 border-t border-hairline pt-5">
              {status !== "suspended" && mayChange && (
                <Button size="sm" aria-label={t(locale, "developers.changeNamed", named)} onClick={() => show("change")}>
                  <Pencil aria-hidden="true" />
                  {t(locale, "developers.change")}
                </Button>
              )}
              <Button size="sm" aria-label={t(locale, "developers.deleteNamed", named)} onClick={() => show("delete")}>
                <Trash2 aria-hidden="true" />
                {t(locale, "developers.delete")}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
