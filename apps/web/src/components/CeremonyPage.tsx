import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fingerprint, KeyRound } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Account } from "../../../accounts/src/contract.ts";
import type { CheckoutView } from "../../../clients/src/contract.ts";
import type { CheckoutReceipt } from "../../../gateway/src/checkout.ts";
import { accountQuery, addPasskey, sameSession, sessionChanged, signersQuery, signOut, vaultWriter } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { approve, checkoutQuery, displayPence, type Purchase, recoverCheckout, returnPath } from "../lib/checkout.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { readPendingOrders } from "../lib/orders.ts";
import { stationName } from "../lib/stations.ts";
import { fromSaved } from "../lib/vault-tickets.ts";
import { SignedOut } from "./AccountPage.tsx";
import { useApp } from "./AppState.tsx";
import { longDate } from "./JourneySummary.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { SignedInAs } from "./SignedInAs.tsx";
import { useAction } from "./use-action.ts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

const refusedAs = (error: unknown, code: string): boolean => error instanceof ApiError && error.code === code;

/** What is bought: the route, the train and what each part of it costs. */
function Order({ locale, order }: { readonly locale: Locale; readonly order: Purchase["order"] }) {
  const route = (from: string, to: string) => t(locale, "home.route", { from: stationName(from, locale), to: stationName(to, locale) });
  if (order.kind === "delay_repay") {
    return (
      <div className="grid gap-1">
        <p className="text-body font-semibold wrap-anywhere text-ink">{route(order.from, order.to)}</p>
        <p className="text-row text-ink-2">
          {t(locale, "ceremony.claimTrain", { time: order.departs, minutes: order.delayMinutes })}
        </p>
        <p className="text-row text-ink-2">
          {t(locale, "ceremony.claimTicket")} <span className="font-mono text-code text-ink">{order.utn}</span>
        </p>
      </div>
    );
  }
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <p className="text-body font-semibold wrap-anywhere text-ink">{route(order.from, order.to)}</p>
        <p className="text-row text-ink-2">
          {longDate(order.date, locale)},{" "}
          <span className="font-mono tabular-nums">
            {order.departs} {"\u2013"} {order.arrives}
          </span>
        </p>
        <p className="text-row text-ink-2">
          {[t(locale, "party.adults", { count: 1 }), ...(order.railcard === null ? [] : [t(locale, `railcard.${order.railcard}`)])].join(", ")}
        </p>
      </div>
      {order.legs.length > 1 && (
        <div className="grid gap-1">
          <h3 id="legs-heading" className="text-ui font-semibold text-ink-2">
            {t(locale, "ceremony.legs", { count: order.legs.length })}
          </h3>
          <ul aria-labelledby="legs-heading" className="grid list-none divide-y divide-hairline border-t border-hairline p-0">
            {order.legs.map((leg) => (
              <li key={`${leg.from}-${leg.to}`} className="flex items-baseline justify-between gap-4 py-2 text-row text-ink">
                <span className="min-w-0 wrap-anywhere">{route(leg.from, leg.to)}</span>
                <span className="font-mono tabular-nums">{displayPence(leg.farePence)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface AskProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly intent: string;
  readonly purchase: Purchase;
  readonly onDone: (userId: Account["userId"], receipt: CheckoutReceipt, stillHere: () => boolean) => Promise<unknown>;
  /** Nothing came of it. The purchase may be over, and the session too. */
  readonly onRefused: (reason: unknown) => Promise<unknown>;
  readonly onSignInAgain: () => Promise<unknown>;
}

function Ask({ locale, account, intent, purchase, onDone, onRefused, onSignInAgain }: AskProps) {
  const { passengerFor } = useApp();
  const queryClient = useQueryClient();
  const { data: signers, error } = useQuery(signersQuery);
  const approving = useAction();
  const adding = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  // Signing in takes the pressed button away and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, []);
  const { name, returnsTo, order, maxPence, expiresAt } = purchase;
  const ticket = order.kind === "ticket";
  const passenger = passengerFor(account.userId);
  const canSign = signers?.some(({ rpId }) => rpId === window.location.hostname);
  const until = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

  const sign = () =>
    void approving.run(async () => {
      const stillHere = sameSession(queryClient);
      let receipt: CheckoutReceipt | null;
      try {
        receipt = await approve(passenger, intent, purchase, stillHere);
      } catch (reason) {
        // The device's own refusals have the status 0, and leave the purchase as it was.
        if (!(reason instanceof ApiError) || reason.status === 0) throw reason;
        if (stillHere()) await onRefused(reason);
        return;
      }
      if (receipt !== null) await onDone(account.userId, receipt, stillHere);
    });
  const add = () =>
    void adding.run(async () => {
      const stillHere = sameSession(queryClient);
      await addPasskey(passenger, account.email ?? "Open GBR", "", stillHere);
      if (stillHere()) await queryClient.invalidateQueries({ queryKey: signersQuery.queryKey });
    });

  return (
    <Card render={<section aria-labelledby="ask-heading" />} className="grid max-w-copy gap-5">
      <div className="grid gap-1">
        <h2 id="ask-heading" ref={heading} tabIndex={-1} className="type-h3 wrap-anywhere text-ink outline-none">
          {t(locale, ticket ? "ceremony.asksTicket" : "ceremony.asksClaim", { name })}
        </h2>
        <SignedInAs locale={locale} account={account} />
      </div>
      <Order locale={locale} order={order} />
      <div className="grid gap-2">
        <dl className="flex items-baseline justify-between gap-4 border-y border-hairline py-3">
          <dt className="text-body font-semibold text-ink">{t(locale, ticket ? "summary.total" : "ceremony.most")}</dt>
          <dd className="font-mono text-body font-semibold tabular-nums text-ink">{displayPence(maxPence)}</dd>
        </dl>
        {!ticket && <p className="text-row text-ink-2">{t(locale, "ceremony.mostNote")}</p>}
      </div>
      <div className="grid gap-1 text-row">
        <p className="text-ink-2">{t(locale, "ceremony.returnsTo")}</p>
        <p className="font-mono text-code wrap-anywhere text-ink">{returnsTo}</p>
        <p className="text-ink-2">{t(locale, "consent.nameNote")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      {approving.refusal !== null && <Problem locale={locale} error={approving.refusal} />}
      {adding.refusal !== null && (
        <Problem locale={locale} error={adding.refusal}>
          {refusedAs(adding.refusal, "reauth_required") && (
            <Button size="sm" onClick={() => void onSignInAgain()} className="justify-self-start">
              {t(locale, "account.signInAgain")}
            </Button>
          )}
        </Problem>
      )}
      {canSign === false && (
        <div className="grid justify-items-start gap-3">
          <p className="text-row text-ink">{t(locale, "ceremony.needsPasskey")}</p>
          <Button variant="primary" size="lg" disabled={adding.busy} onClick={add}>
            <KeyRound aria-hidden="true" />
            {t(locale, "account.add")}
          </Button>
        </div>
      )}
      {canSign === true && (
        <div className="grid justify-items-start gap-3">
          <Button variant="primary" size="lg" disabled={approving.busy} onClick={sign}>
            <Fingerprint aria-hidden="true" />
            {t(locale, "ceremony.approve")}
          </Button>
          <p className="text-ui text-ink-2">{t(locale, "ceremony.approveNote", { time: until.format(new Date(expiresAt)) })}</p>
        </div>
      )}
      <Link to="/" className={buttonVariants({ className: "justify-self-start" })}>
        {t(locale, "ceremony.decline")}
      </Link>
    </Card>
  );
}

const Outcome = ({ children }: { readonly children: ReactNode }) => (
  <Card className="grid max-w-copy justify-items-start gap-5">{children}</Card>
);

/** The way back is an address on this site: its Worker knows the app's, and this page does not. */
const BackToApp = ({ locale, intent }: { readonly locale: Locale; readonly intent: string }) => (
  <a href={returnPath(intent)} className={buttonVariants({ variant: "primary" })}>
    {t(locale, "consent.back")}
  </a>
);

const ToWallet = ({ locale }: { readonly locale: Locale }) => (
  <Link to="/tickets" className={buttonVariants()}>
    {t(locale, "ceremony.wallet")}
  </Link>
);

function Closed({ locale, intent, view }: { readonly locale: Locale; readonly intent: string; readonly view: Extract<CheckoutView, { kind: "closed" }> }) {
  const { reason, back } = view;
  return (
    <Outcome>
      <Status tone={reason === "settled" ? "good" : "bad"}>
        {t(locale, reason === "settled" ? "ceremony.done" : "ceremony.closed")}
      </Status>
      <p className="text-row text-ink-2">{t(locale, `ceremony.closed.${reason}`)}</p>
      <div className="flex flex-wrap gap-3">
        {back !== null && <BackToApp locale={locale} intent={intent} />}
        {(reason === "settled" || reason === "used") && <ToWallet locale={locale} />}
      </div>
    </Outcome>
  );
}

/** Shown when there is something to say before the passenger leaves. */
function Done({ locale, intent, receipt }: { readonly locale: Locale; readonly intent: string; readonly receipt: CheckoutReceipt }) {
  const said =
    receipt.kind === "ticket"
      ? t(locale, "ceremony.onDevice")
      : receipt.duplicate
        ? t(locale, "claim.duplicate", { amount: receipt.refundDisplay })
        : receipt.eligible
          ? t(locale, "ceremony.claimPaid", { amount: receipt.refundDisplay })
          : t(locale, "claim.nothingMore", { total: receipt.cumulativePaidDisplay });
  return (
    <Outcome>
      <Status live tone="good">
        {t(locale, "ceremony.done")}
      </Status>
      <p className="text-row text-ink-2">{said}</p>
      <div className="flex flex-wrap gap-3">
        <BackToApp locale={locale} intent={intent} />
        <ToWallet locale={locale} />
      </div>
    </Outcome>
  );
}

/** Where a passenger approves what another app asks them to buy, with a passkey that only this site can ask for. */
export function CeremonyPage({ intent }: { readonly intent: string | null }) {
  const { locale, passengerFor, saveTicket, forgetReplaced } = useApp();
  const queryClient = useQueryClient();
  const { data: account, error: accountError } = useQuery(accountQuery);
  const signedIn = account !== undefined && account !== null;
  const { data: view, error: viewError } = useQuery({ ...checkoutQuery(intent ?? ""), enabled: signedIn && intent !== null });
  const [over, setOver] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [receipt, setReceipt] = useState<{ readonly userId: Account["userId"]; readonly data: CheckoutReceipt } | null>(null);
  const switching = useAction();
  const clearSwitching = switching.clear;
  const recovered = useRef<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const wasSignedIn = useRef(false);
  const userId = account?.userId ?? null;
  useEffect(() => {
    if (userId !== null) setOver(false);
    setRefusal(null);
    setReceipt(null);
    clearSwitching();
  }, [userId, clearSwitching]);
  useEffect(() => {
    if (wasSignedIn.current && account === null && document.activeElement === document.body) {
      contentRef.current?.querySelector("h2")?.focus();
    }
    if (account !== undefined) wasSignedIn.current = signedIn;
  }, [account, signedIn]);
  useEffect(() => {
    if (!signedIn || intent === null || view?.kind !== "closed" || view.reason !== "used") return;
    const attempt = `${account.userId}:${intent}`;
    if (recovered.current === attempt) return;
    const pending = readPendingOrders().find((order) => order.intentId === intent);
    if (pending === undefined) return;
    recovered.current = attempt;
    const write = vaultWriter(queryClient, checkoutQuery(intent).queryKey);
    void recoverCheckout(passengerFor(account.userId), intent, pending.pickupSecret)
      .then((next) => {
        if (next.kind === "closed" && (next.reason === "settled" || next.reason === "refunded") && write(next)) return;
        if (recovered.current === attempt) recovered.current = null;
      })
      .catch(() => {
        if (recovered.current === attempt) recovered.current = null;
      });
  }, [signedIn, account, intent, view, passengerFor, queryClient]);
  const change = (ended: boolean) => {
    recovered.current = null;
    setOver(ended);
    setRefusal(null);
    setReceipt(null);
    switching.clear();
    forgetReplaced();
    return sessionChanged(queryClient);
  };
  const switchAccount = () =>
    void switching.run(async () => {
      const stillHere = sameSession(queryClient);
      try {
        await signOut();
      } catch (reason) {
        if (stillHere()) throw reason;
        return;
      }
      if (stillHere()) await change(false);
    });
  const onRefused = async (reason: unknown) => {
    // The page already says so at its top, and shows who is signed in.
    if (refusedAs(reason, "passenger_changed")) return;
    // The button was at the foot of a long card, and what happened is said at the top.
    window.scrollTo(0, 0);
    if (refusedAs(reason, "unauthenticated")) return change(true);
    setRefusal(reason);
    if (intent !== null) await queryClient.invalidateQueries({ queryKey: checkoutQuery(intent).queryKey });
  };
  const onDone = async (owner: Account["userId"], done: CheckoutReceipt, stillHere: () => boolean) => {
    if (intent === null) return;
    if (done.kind === "ticket" && done.saved) {
      if (!stillHere()) return;
      window.location.assign(returnPath(intent));
      // The page is on its way out, and its button stays as it is until then.
      await new Promise(() => undefined);
    }
    const ticket = done.kind === "ticket" ? fromSaved(done.ticket) : null;
    const current = stillHere();
    if (ticket !== null) await saveTicket(ticket, { deviceOnly: !current });
    if (!current || !stillHere()) return;
    window.scrollTo(0, 0);
    setReceipt({ userId: owner, data: done });
  };
  const error = account === undefined ? accountError : signedIn && view === undefined ? viewError : null;

  const content = () => {
    if (intent === null || refusedAs(viewError, "intent_not_found")) {
      return (
        <Outcome>
          <Status tone="bad">{t(locale, "ceremony.closed")}</Status>
          <p className="text-row text-ink-2">{t(locale, "ceremony.closed.unknown")}</p>
          {account && <SignedInAs locale={locale} account={account} />}
          {switching.refusal !== null && <Problem locale={locale} error={switching.refusal} />}
          <div className="flex flex-wrap gap-3">
            {intent !== null && account && (
              <Button disabled={switching.busy} onClick={switchAccount}>
                {t(locale, "account.switchAccount")}
              </Button>
            )}
            <Link to="/" className={buttonVariants()}>
              {t(locale, "consent.home")}
            </Link>
          </div>
        </Outcome>
      );
    }
    if (error) {
      return (
        <Problem locale={locale} error={error}>
          <Button size="sm" onClick={() => void change(false)} className="justify-self-start">
            {t(locale, "account.retry")}
          </Button>
        </Problem>
      );
    }
    if (account === null) {
      return (
        <>
          <Status live tone="ask">
            {t(locale, over ? "ceremony.signedOut" : "ceremony.signInFirst")}
          </Status>
          <SignedOut locale={locale} onSignedIn={() => change(false)} />
        </>
      );
    }
    if (account === undefined || view === undefined) return <Status tone="busy">{t(locale, "ceremony.checking")}</Status>;
    if (receipt !== null && receipt.userId === account.userId) return <Done locale={locale} intent={intent} receipt={receipt.data} />;
    return (
      <>
        {refusal !== null && <Problem locale={locale} error={refusal} />}
        {view.kind === "closed" ? (
          <Closed locale={locale} intent={intent} view={view} />
        ) : (
          <Ask
            key={account.userId}
            locale={locale}
            account={account}
            intent={intent}
            purchase={view}
            onDone={onDone}
            onRefused={onRefused}
            onSignInAgain={() => signOut().then(() => change(false))}
          />
        )}
      </>
    );
  };
  return (
    <Page title={t(locale, "ceremony.heading")}>
      <div ref={contentRef} className="grid gap-6">{content()}</div>
    </Page>
  );
}
