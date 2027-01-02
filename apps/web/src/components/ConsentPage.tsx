import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Account } from "../../../accounts/src/contract.ts";
import type { ConsentView } from "../../../clients/src/contract.ts";
import { accountQuery, type Passenger, sameSession, sessionChanged, signOut } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { consentQuery, decide } from "../lib/consent.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { SignedOut } from "./AccountPage.tsx";
import { useApp } from "./AppState.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { SignedInAs } from "./SignedInAs.tsx";
import { useAction } from "./use-action.ts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

const isOver = (error: unknown): boolean => error instanceof ApiError && error.code === "unauthenticated";

function Refused({ locale, reason, back }: { readonly locale: Locale } & Omit<Extract<ConsentView, { kind: "refused" }>, "kind">) {
  return (
    <Card className="grid max-w-copy justify-items-start gap-5">
      <Status tone="bad">{t(locale, "consent.refused")}</Status>
      <p className="text-row text-ink-2">{t(locale, `consent.refused.${reason}`)}</p>
      {/* An app that is not established gives no address that is safe to offer. */}
      {back === null ? (
        <Link to="/" className={buttonVariants()}>
          {t(locale, "consent.home")}
        </Link>
      ) : (
        <a href={back} className={buttonVariants()}>
          {t(locale, "consent.back")}
        </a>
      )}
    </Card>
  );
}

interface AskProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly ask: Extract<ConsentView, { kind: "ask" }>;
  readonly onDecide: (passenger: Passenger, allow: boolean) => Promise<unknown>;
  readonly onSwitchAccount: () => Promise<unknown>;
}

function Ask({ locale, account, ask: { name, returnsTo, scopes }, onDecide, onSwitchAccount }: AskProps) {
  const { passengerFor } = useApp();
  const action = useAction();
  const [left, setLeft] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // Signing in takes the pressed button away and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, []);
  const answer = (allow: boolean) =>
    void action.run(async () => {
      await onDecide(passengerFor(account.userId), allow);
      setLeft(true);
    });
  const waiting = action.busy || left;
  return (
    <Card render={<section aria-labelledby="ask-heading" />} className="grid max-w-copy gap-5">
      <div className="grid justify-items-start gap-2">
        <h2 id="ask-heading" ref={heading} tabIndex={-1} className="type-h3 wrap-anywhere text-ink outline-none">
          {t(locale, "consent.asks", { name })}
        </h2>
        <SignedInAs locale={locale} account={account} />
        <Button size="sm" disabled={waiting} onClick={() => void action.run(onSwitchAccount)}>
          {t(locale, "account.switchAccount")}
        </Button>
      </div>
      <ul className="grid list-none divide-y divide-hairline border-y border-hairline p-0">
        {scopes.map((scope) => (
          <li key={scope} className="flex items-start gap-3 py-2.5 text-row text-ink">
            <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-ink-3" />
            {t(locale, `consent.scope.${scope}`)}
          </li>
        ))}
      </ul>
      <div className="grid gap-1 text-row">
        <p className="text-ink-2">{t(locale, "consent.returnsTo")}</p>
        <p className="font-mono text-code wrap-anywhere text-ink">{returnsTo}</p>
        <p className="text-ink-2">{t(locale, "consent.nameNote")}</p>
      </div>
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" disabled={waiting} onClick={() => answer(true)}>
          {t(locale, "consent.allow")}
        </Button>
        <Button disabled={waiting} onClick={() => answer(false)}>
          {t(locale, "consent.deny")}
        </Button>
      </div>
    </Card>
  );
}

/** Where a passenger lets another app act for them, or does not. */
export function ConsentPage({ request }: { readonly request: string }) {
  const { locale, forgetReplaced } = useApp();
  const queryClient = useQueryClient();
  const { data: account, error: accountError } = useQuery(accountQuery);
  const signedIn = account !== undefined && account !== null;
  const { data: view, error: viewError } = useQuery({ ...consentQuery(request), enabled: signedIn });
  const [over, setOver] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (signedIn) setOver(false);
    if (wasSignedIn.current && account === null && document.activeElement === document.body) {
      contentRef.current?.querySelector("h2")?.focus();
    }
    if (account !== undefined) wasSignedIn.current = signedIn;
  }, [account, signedIn]);
  const change = (ended: boolean) => {
    setOver(ended);
    forgetReplaced();
    return sessionChanged(queryClient);
  };
  const onSwitchAccount = () => signOut().then(() => change(false));
  const onDecide = async (passenger: Passenger, allow: boolean) => {
    const stillHere = sameSession(queryClient);
    try {
      await decide(queryClient, passenger, request, allow);
    } catch (reason) {
      if (!isOver(reason)) throw reason;
      if (!stillHere()) return;
      await change(true);
      // The buttons were at the foot of a long card, and what happened is said at the top.
      window.scrollTo(0, 0);
    }
  };
  const error = account === undefined ? accountError : signedIn && view === undefined ? viewError : null;

  return (
    <Page title={t(locale, "consent.heading")}>
      <div ref={contentRef} className="grid gap-6">
        {error ? (
          <Problem locale={locale} error={error}>
            <Button size="sm" onClick={() => void change(false)} className="justify-self-start">
              {t(locale, "account.retry")}
            </Button>
          </Problem>
        ) : (
          account !== null && view === undefined && <Status tone="busy">{t(locale, "consent.checking")}</Status>
        )}
        {account === null && (
          <>
            <Status live tone="ask">
              {t(locale, over ? "refusal.unauthenticated" : "consent.signInFirst")}
            </Status>
            <SignedOut locale={locale} onSignedIn={() => change(false)} />
          </>
        )}
        {signedIn && view?.kind === "refused" && <Refused locale={locale} reason={view.reason} back={view.back} />}
        {signedIn && view?.kind === "ask" && <Ask key={account.userId} locale={locale} account={account} ask={view} onDecide={onDecide} onSwitchAccount={onSwitchAccount} />}
      </div>
    </Page>
  );
}
