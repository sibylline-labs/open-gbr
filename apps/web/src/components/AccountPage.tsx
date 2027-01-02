import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, LogOut, Mail, UserPlus } from "lucide-react";
import { type FormEvent, Fragment, useEffect, useRef, useState } from "react";
import type { Account, EmailStarted } from "../../../accounts/src/contract.ts";
import {
  accountQuery,
  addPasskey,
  type Passenger,
  sameSession,
  sessionChanged,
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
import { ConnectedApps } from "./ConnectedApps.tsx";
import { Page } from "./Page.tsx";
import { Passkeys } from "./Passkeys.tsx";
import { useAction } from "./use-action.ts";
import { Problem } from "./Problem.tsx";
import { SaveTickets } from "./SaveTickets.tsx";
import { SavedAssist } from "./SavedAssist.tsx";
import { SavedCommutes } from "./SavedCommutes.tsx";
import { SavedData } from "./SavedData.tsx";
import { SavedDelayRepay } from "./SavedDelayRepay.tsx";
import { SavedRailcards } from "./SavedRailcards.tsx";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

/** An email address that breaks after its `@` or a dot, not in the middle of a word. */
const Address = ({ email }: { readonly email: string }) => (
  <span className="wrap-anywhere">
    {email.split(/(?<=[@.])/).map((part, at) => (
      <Fragment key={at}>
        {part}
        <wbr />
      </Fragment>
    ))}
  </span>
);

interface EmailSignInProps {
  readonly locale: Locale;
  readonly action: ReturnType<typeof useAction>;
  /** Something else on the page is under way. */
  readonly blocked: boolean;
  /** The passenger is trying to sign in, so any older notice no longer holds. */
  readonly onAttempt?: () => void;
  /** Told whether a code is on its way, which makes entering it the next step. */
  readonly onSent: (sent: boolean) => void;
  readonly onSignedIn: () => Promise<unknown>;
}

function EmailSignIn({ locale, action: { busy: working, refusal, run, clear }, blocked, onAttempt, onSent, onSignedIn }: EmailSignInProps) {
  const busy = working || blocked;
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<EmailStarted | null>(null);
  const [restarted, setRestarted] = useState(false);
  const [code, setCode] = useState("");
  const [invalid, setInvalid] = useState<string>();
  const wrongCode = refusal instanceof ApiError && refusal.code === "code_refused";
  const badAddress = sent === null && refusal instanceof ApiError && refusal.status === 400;
  const error = wrongCode ? t(locale, "refusal.code_refused") : badAddress ? t(locale, "account.emailNeeded") : invalid;
  /** What was wrong was wrong with the last thing typed. */
  const edited = () => {
    setInvalid(undefined);
    clear();
  };

  const send = (event: FormEvent) => {
    event.preventDefault();
    onAttempt?.();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setInvalid(t(locale, "account.emailNeeded"));
      return;
    }
    setInvalid(undefined);
    void run(async () => {
      setSent(await startEmail(email));
      onSent(true);
    });
  };
  const verify = (event: FormEvent) => {
    event.preventDefault();
    onAttempt?.();
    if (!/^\d{6}$/.test(code)) {
      setInvalid(t(locale, "account.codeNeeded"));
      return;
    }
    setInvalid(undefined);
    void run(async () => {
      if (sent === null) return;
      await verifyEmail(email, code, sent.attempt);
      await onSignedIn();
    });
  };
  const startOver = () => {
    setSent(null);
    onSent(false);
    setRestarted(true);
    setCode("");
    edited();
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
          <Input
            type="email"
            autoFocus={restarted}
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(e) => {
              setEmail(e.currentTarget.value);
              edited();
            }}
          />
        </Field>
        {refusal !== null && !badAddress && <Problem locale={locale} error={refusal} />}
        <Button type="submit" disabled={busy}>
          <Mail aria-hidden="true" />
          {t(locale, "account.sendCode")}
        </Button>
      </form>
    );
  }
  return (
    <form noValidate onSubmit={verify} className="grid justify-items-start gap-4">
      <div role="status">
        <Status tone="good">
          {t(locale, "account.codeSent")} <Address email={email.trim()} />
        </Status>
      </div>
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
          onChange={(e) => {
            setCode(e.currentTarget.value.replace(/\D/g, ""));
            edited();
          }}
          className="font-mono tabular-nums"
        />
      </Field>
      {refusal !== null && !wrongCode && <Problem locale={locale} error={refusal} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {t(locale, "account.useCode")}
        </Button>
        <Button disabled={busy} onClick={startOver}>
          {t(locale, "account.otherEmail")}
        </Button>
      </div>
    </form>
  );
}

/** Every way to sign in or up here. */
export function SignedOut({
  locale,
  onAttempt,
  onSignedIn,
}: {
  readonly locale: Locale;
  readonly onAttempt?: () => void;
  readonly onSignedIn: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const { data: methods, error } = useQuery(signInMethodsQuery);
  const signIn = useAction();
  const byEmail = useAction();
  const signUp = useAction();
  const [codeSent, setCodeSent] = useState(false);
  const busy = signIn.busy || byEmail.busy || signUp.busy;
  const then = (action: (stillHere: () => boolean) => Promise<boolean>) => async () => {
    const stillHere = sameSession(queryClient);
    if (await action(stillHere)) await onSignedIn();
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
          <Button
            variant={codeSent ? "secondary" : "primary"}
            size="lg"
            disabled={busy}
            onClick={() => {
              onAttempt?.();
              void signIn.run(then(signInWithPasskey));
            }}
          >
            <Fingerprint aria-hidden="true" />
            {t(locale, "account.signInPasskey")}
          </Button>
        )}
        {methods.email && (
          <section className="grid gap-4 border-t border-hairline pt-5">
            <h3 className="text-row font-semibold text-ink">{t(locale, "account.or")}</h3>
            <EmailSignIn
              locale={locale}
              action={byEmail}
              blocked={signIn.busy || signUp.busy}
              {...(onAttempt === undefined ? {} : { onAttempt })}
              onSent={setCodeSent}
              onSignedIn={onSignedIn}
            />
          </section>
        )}
      </Card>
      {methods.passkey && (
        <Card className="grid gap-5">
          <div>
            <h2 className="type-h3 text-ink">{t(locale, "account.new")}</h2>
            <p className="mt-1 text-row text-ink-2">{t(locale, "account.newNote")}</p>
          </div>
          {signUp.refusal !== null && <Problem locale={locale} error={signUp.refusal} />}
          <Button
            size="lg"
            disabled={busy}
            onClick={() => {
              onAttempt?.();
              void signUp.run(then((stillHere) => signUpWithPasskey("Open GBR", stillHere)));
            }}
          >
            <UserPlus aria-hidden="true" />
            {t(locale, "account.create")}
          </Button>
        </Card>
      )}
    </div>
  );
}

type Notice = "account.signedOut" | "refusal.unauthenticated" | "account.deleted";

interface SignedInProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly passenger: Passenger;
  /** The session is over: the passenger ended it, or it ended elsewhere. */
  readonly onOver: (notice: Notice) => Promise<unknown>;
}

function SignedIn({ locale, account, passenger, onOver }: SignedInProps) {
  const queryClient = useQueryClient();
  const adding = useAction();
  const leaving = useAction();
  const [label, setLabel] = useState("");
  const [added, setAdded] = useState(false);
  const add = (event: FormEvent) => {
    event.preventDefault();
    setAdded(false);
    void adding.run(async () => {
      const stillHere = sameSession(queryClient);
      try {
        await addPasskey(passenger, account.email ?? "Open GBR", label.trim(), stillHere);
      } catch (reason) {
        if (!(reason instanceof ApiError && reason.code === "unauthenticated")) throw reason;
        if (stillHere()) await onOver("refusal.unauthenticated");
        return;
      }
      if (!stillHere()) return;
      setLabel("");
      setAdded(true);
      await queryClient.invalidateQueries({ queryKey: accountQuery.queryKey });
    });
  };
  const leave = () =>
    leaving.run(async () => {
      await signOut();
      await onOver("account.signedOut");
    });
  const stale = adding.refusal instanceof ApiError && adding.refusal.code === "reauth_required";

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card className="grid gap-5">
        <div>
          <h2 tabIndex={-1} className="type-h3 text-ink">
            {t(locale, "account.signedIn")}
          </h2>
          {account.email !== null && (
            <p className="mt-1 text-row text-ink-2">
              <Address email={account.email} />
            </p>
          )}
        </div>
        <Passkeys
          locale={locale}
          account={account}
          passenger={passenger}
          onOver={() => onOver("refusal.unauthenticated")}
          onChange={() => setAdded(false)}
          onSignInAgain={() => void leave()}
        />
        {leaving.refusal !== null && <Problem locale={locale} error={leaving.refusal} />}
        <Button disabled={leaving.busy} onClick={leave} className="justify-self-start">
          <LogOut aria-hidden="true" />
          {t(locale, "account.signOut")}
        </Button>
      </Card>
      <Card>
        <form noValidate onSubmit={add} className="grid justify-items-start gap-5">
          <div>
            <h2 className="type-h3 text-ink">{t(locale, "account.addHeading")}</h2>
            <p className="mt-1 text-row text-ink-2">{t(locale, "account.addNote")}</p>
          </div>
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
  const { locale, passengerFor, forgetReplaced } = useApp();
  const queryClient = useQueryClient();
  const { data: account, error, refetch } = useQuery(accountQuery);
  const [notice, setNotice] = useState<Notice | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const shown = useRef<boolean>(undefined);
  const signedIn = account === undefined ? undefined : account !== null;
  // A sign-in in another tab brings a session here without calling `change(null)`, so any earlier notice no longer holds.
  if (signedIn && notice !== null) setNotice(null);
  const passenger = account ? passengerFor(account.userId) : null;

  // The button that was pressed goes away with its view and the focus with it, so the new view's heading takes it.
  useEffect(() => {
    if (signedIn === undefined) return;
    const swapped = shown.current !== undefined && shown.current !== signedIn;
    if (swapped && document.activeElement === document.body) content.current?.querySelector("h2")?.focus();
    shown.current = signedIn;
  }, [signedIn]);

  const change = (next: Notice | null) => {
    setNotice(next);
    forgetReplaced();
    return sessionChanged(queryClient);
  };
  return (
    <Page title={t(locale, "account.heading")} {...(signedIn ? {} : { lead: t(locale, "account.lead") })}>
      <div ref={content}>
        {account === undefined && error && (
          <Problem locale={locale} error={error}>
            <Button size="sm" onClick={() => refetch()} className="justify-self-start">
              {t(locale, "account.retry")}
            </Button>
          </Problem>
        )}
        {account === undefined && !error && <Status tone="busy">{t(locale, "account.checking")}</Status>}
        {account === null && notice !== null && (
          <Status live tone={notice === "refusal.unauthenticated" ? "ask" : "good"} className="mb-6">
            {t(locale, notice)}
          </Status>
        )}
        {account === null && <SignedOut locale={locale} onAttempt={() => setNotice(null)} onSignedIn={() => change(null)} />}
        {account && <SaveTickets key={`tickets:${account.userId}`} locale={locale} />}
        {account && passenger && <SignedIn key={`account:${account.userId}`} locale={locale} account={account} passenger={passenger} onOver={change} />}
        {account && passenger && (
          <div key={`saved:${account.userId}`} className="mt-6 grid items-start gap-6 lg:grid-cols-2">
            <SavedRailcards locale={locale} passenger={passenger} />
            <SavedCommutes locale={locale} passenger={passenger} />
            <SavedDelayRepay locale={locale} passenger={passenger} />
            <SavedAssist locale={locale} passenger={passenger} />
            <ConnectedApps locale={locale} passenger={passenger} />
            <SavedData
              locale={locale}
              passenger={passenger}
              onDeleted={() => change("account.deleted")}
              onSignInAgain={() => void signOut().then(() => change("account.signedOut"))}
            />
          </div>
        )}
      </div>
    </Page>
  );
}
