import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, KeyRound, LogOut, Mail, UserPlus } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Account } from "../../../accounts/src/contract.ts";
import {
  accountQuery,
  addPasskey,
  signInMethodsQuery,
  signInWithPasskey,
  signOut,
  signUpWithPasskey,
  startEmail,
  verifyEmail,
} from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

/** Runs one action at a time and keeps what the last one failed with. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const run = async (action: () => Promise<unknown>) => {
    setRefusal(null);
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      setRefusal(reason);
    } finally {
      setBusy(false);
    }
  };
  return { busy, refusal, run };
}

interface EmailSignInProps {
  readonly locale: Locale;
  readonly action: ReturnType<typeof useAction>;
  readonly onSignedIn: () => Promise<unknown>;
}

function EmailSignIn({ locale, action: { busy, run }, onSignedIn }: EmailSignInProps) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ readonly devCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError(t(locale, "account.emailNeeded"));
      return;
    }
    setError(undefined);
    void run(async () => setSent(await startEmail(email)));
  };
  const verify = (event: FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError(t(locale, "account.codeNeeded"));
      return;
    }
    setError(undefined);
    void run(async () => {
      await verifyEmail(email, code);
      await onSignedIn();
    });
  };
  const startOver = () => {
    setSent(null);
    setCode("");
    setError(undefined);
  };

  if (sent === null) {
    return (
      <form noValidate onSubmit={send} className="grid justify-items-start gap-4">
        <Field
          label={t(locale, "account.email")}
          description={t(locale, "account.emailNote")}
          error={error}
          className="w-full"
        >
          <Input type="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.currentTarget.value)} />
        </Field>
        <Button type="submit" disabled={busy}>
          <Mail aria-hidden="true" />
          {t(locale, "account.sendCode")}
        </Button>
      </form>
    );
  }
  return (
    <form noValidate onSubmit={verify} className="grid justify-items-start gap-4">
      <Status live tone="good" className="wrap-anywhere">
        {t(locale, "account.codeSent", { email: email.trim() })}
      </Status>
      <Field
        label={t(locale, "account.code")}
        description={
          sent.devCode === undefined ? t(locale, "account.codeNote") : t(locale, "account.codeNoteDev", { code: sent.devCode })
        }
        error={error}
        className="w-full"
      >
        <Input
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.currentTarget.value.replace(/\D/g, ""))}
          className="font-mono tabular-nums"
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {t(locale, "account.useCode")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={startOver}>
          {t(locale, "account.otherEmail")}
        </Button>
      </div>
    </form>
  );
}

function SignedOut({ locale, onSignedIn }: { readonly locale: Locale; readonly onSignedIn: () => Promise<unknown> }) {
  const { data: methods, error } = useQuery(signInMethodsQuery);
  const signIn = useAction();
  const signUp = useAction();
  const busy = signIn.busy || signUp.busy;
  const then = (action: () => Promise<unknown>) => async () => {
    await action();
    await onSignedIn();
  };
  if (error) return <Problem locale={locale} error={error} />;
  if (methods === undefined) return <Status tone="busy">{t(locale, "account.checking")}</Status>;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card className="grid gap-5">
        <h2 tabIndex={-1} className="type-h3 text-ink">
          {t(locale, "account.signIn")}
        </h2>
        {signIn.refusal !== null && <Problem locale={locale} error={signIn.refusal} />}
        {methods.passkey && (
          <Button variant="primary" size="lg" disabled={busy} onClick={() => signIn.run(then(signInWithPasskey))}>
            <Fingerprint aria-hidden="true" />
            {t(locale, "account.signInPasskey")}
          </Button>
        )}
        {methods.email && (
          <section className="grid gap-4 border-t border-hairline pt-5">
            <h3 className="text-row font-semibold text-ink">{t(locale, "account.or")}</h3>
            <EmailSignIn locale={locale} action={signIn} onSignedIn={onSignedIn} />
          </section>
        )}
      </Card>
      {methods.passkey && (
        <Card className="grid gap-5">
          <h2 className="type-h3 text-ink">{t(locale, "account.new")}</h2>
          <p className="text-row text-ink-2">{t(locale, "account.newNote")}</p>
          {signUp.refusal !== null && <Problem locale={locale} error={signUp.refusal} />}
          <Button size="lg" disabled={busy} onClick={() => signUp.run(then(() => signUpWithPasskey("Open GBR")))}>
            <UserPlus aria-hidden="true" />
            {t(locale, "account.create")}
          </Button>
        </Card>
      )}
    </div>
  );
}

interface SignedInProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly onChange: () => Promise<unknown>;
}

function SignedIn({ locale, account, onChange }: SignedInProps) {
  const adding = useAction();
  const leaving = useAction();
  const [label, setLabel] = useState("");
  const [added, setAdded] = useState(false);
  const add = (event: FormEvent) => {
    event.preventDefault();
    setAdded(false);
    void adding.run(async () => {
      await addPasskey(account.email ?? "Open GBR", label.trim());
      setLabel("");
      setAdded(true);
      await onChange();
    });
  };
  const leave = () =>
    leaving.run(async () => {
      await signOut();
      await onChange();
    });
  const dated = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  const stale = adding.refusal instanceof ApiError && adding.refusal.code === "reauth_required";

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card className="grid gap-5">
        <div>
          <h2 tabIndex={-1} className="type-h3 text-ink">
            {t(locale, "account.signedIn")}
          </h2>
          <p className="mt-1 text-row wrap-anywhere text-ink-2">{account.email ?? t(locale, "account.noEmail")}</p>
        </div>
        <section aria-labelledby="passkeys-heading" className="border-t border-hairline pt-5">
          <h3 id="passkeys-heading" className="text-row font-semibold text-ink">
            {t(locale, "account.passkeys")}
          </h3>
          {account.passkeys.length === 0 ? (
            <p className="mt-2 text-row text-ink-2">{t(locale, "account.noPasskeys")}</p>
          ) : (
            <ul className="mt-2 grid list-none divide-y divide-hairline p-0">
              {account.passkeys.map(({ id, label: name, createdAt }) => (
                <li key={id} className="flex items-center gap-3 py-2.5 text-row">
                  <KeyRound aria-hidden="true" className="size-4 shrink-0 text-ink-3" />
                  <span className="min-w-0 wrap-anywhere text-ink">{name}</span>
                  <span className="ml-auto shrink-0 text-ui text-ink-2">
                    {t(locale, "account.added", { date: dated.format(new Date(createdAt)) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        {leaving.refusal !== null && <Problem locale={locale} error={leaving.refusal} />}
        <Button disabled={leaving.busy} onClick={leave} className="justify-self-start">
          <LogOut aria-hidden="true" />
          {t(locale, "account.signOut")}
        </Button>
      </Card>
      <Card>
        <form noValidate onSubmit={add} className="grid justify-items-start gap-5">
          <h2 className="type-h3 text-ink">{t(locale, "account.addHeading")}</h2>
          <p className="text-row text-ink-2">{t(locale, "account.addNote")}</p>
          <Field label={t(locale, "account.label")} description={t(locale, "account.labelNote")} className="w-full">
            <Input autoComplete="off" maxLength={64} value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
          </Field>
          {adding.refusal !== null && (
            <Problem locale={locale} error={adding.refusal}>
              {stale && (
                <Button size="sm" disabled={leaving.busy} onClick={leave} className="justify-self-start">
                  {t(locale, "account.signInAgain")}
                </Button>
              )}
            </Problem>
          )}
          {added && (
            <Status live tone="good">
              {t(locale, "account.passkeyAdded")}
            </Status>
          )}
          <Button type="submit" disabled={adding.busy || leaving.busy}>
            <Fingerprint aria-hidden="true" />
            {t(locale, "account.add")}
          </Button>
        </form>
      </Card>
    </div>
  );
}

/** Signing in and up, and what a passenger's account holds. Nothing else on the site needs it. */
export function AccountPage() {
  const { locale } = useApp();
  const queryClient = useQueryClient();
  const { data: account, error } = useQuery(accountQuery);
  const content = useRef<HTMLDivElement>(null);
  const acted = useRef(false);
  const signedIn = account === undefined ? undefined : account !== null;

  // The button that was pressed goes away with its view, and the focus would go with it.
  useEffect(() => {
    if (acted.current) content.current?.querySelector("h2")?.focus();
    acted.current = false;
  }, [signedIn]);

  const refresh = () => {
    acted.current = true;
    return queryClient.fetchQuery(accountQuery);
  };
  return (
    <Page title={t(locale, "account.heading")} lead={t(locale, "account.lead")}>
      <div ref={content}>
        {account === undefined && error && <Problem locale={locale} error={error} />}
        {account === undefined && !error && <Status tone="busy">{t(locale, "account.checking")}</Status>}
        {account === null && <SignedOut locale={locale} onSignedIn={refresh} />}
        {account && <SignedIn locale={locale} account={account} onChange={refresh} />}
      </div>
    </Page>
  );
}
