/**
 * An offer the passenger can sign.
 *
 * Invariants:
 *  - What is signed is built from what this card shows. The offer's own `scope` and `submitTo` are not read.
 *  - With no matching quote or wallet ticket there is nothing to sign with, so there is no button.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PenLine } from "lucide-react";
import { useRef, useState } from "react";
import { formatGbp, normalizeRailcardCode } from "@open-gbr/rail-core";
import { signForChatChange, signForRefund } from "../../lib/aftercare.ts";
import { sameSession } from "../../lib/account.ts";
import { signForClaim, signForTrip } from "../../lib/booking.ts";
import type { Item } from "../../lib/chat.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import type { SignerKind } from "../../lib/mandate-signer.ts";
import { isForTrain, singleAdultTrip, usePendingOrders } from "../../lib/orders.ts";
import type { StoredTrip, WalletTicket } from "../../lib/pwa-wallet.ts";
import { stationName } from "../../lib/stations.ts";
import { useVaultSigner } from "../../lib/use-vault-signer.ts";
import { useApp } from "../AppState.tsx";
import { longDate } from "../JourneySummary.tsx";
import { Problem } from "../Problem.tsx";
import { type Receipt, receiptText, type Send, useConcierge } from "./ConciergeState.tsx";
import { ChatCard } from "./ToolCards.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Status } from "@/components/ui/status";

type OfferItem = Extract<Item, { kind: "offer" }>;
type BuyOffer = Extract<OfferItem["offer"], { kind: "rail:ticket_issue" }>;
type Sign = (signer: SignerKind, stillHere: () => boolean) => Promise<Send>;

/** The trip as the wallet keeps it, or null when its train is not known. */
function tripOf(offer: BuyOffer, quote: OfferItem["quote"]): Omit<StoredTrip, "signer"> | null {
  const [first] = quote?.legs ?? [];
  if (quote === null || first === undefined || quote.departureTime === null || quote.arrivalTime === null) return null;
  const { from, to, date, maxPence: farePence } = offer;
  const railcard = offer.railcard === null ? null : normalizeRailcardCode(offer.railcard);
  return singleAdultTrip({ from, to, date, departure: quote.departureTime, arrival: quote.arrivalTime, farePence, ticketType: first.ticketType, isSplit: quote.isSplit, railcard });
}

/** How to sign an offer, or null when this page does not hold what it takes. */
function signerFor({ offer, quote }: OfferItem, tickets: readonly WalletTicket[] | null): Sign | null {
  if (offer.kind === "rail:ticket_issue") {
    const trip = tripOf(offer, quote);
    if (trip === null) return null;
    return async (signer, stillHere) => {
      const send = await signForTrip({ ...trip, signer }, stillHere);
      return async (keep) => ({ kind: "bought", ticket: await send(keep) });
    };
  }
  const ticket = tickets?.find(({ utn, ended }) => utn === offer.ticketUtn && ended === undefined);
  const trip = ticket?.trip;
  if (ticket === undefined || trip === undefined) return null;

  if (offer.kind === "rail:delay_repay") {
    // The sold route and cap shown have to be what is signed.
    if (trip.from !== offer.from || trip.to !== offer.to || trip.farePence !== offer.maxPence) return null;
    return async (signer, stillHere) => {
      const send = await signForClaim(
        { ...ticket, trip },
        offer.leg,
        offer.serviceId,
        signer,
        stillHere,
        { from: offer.boardAt ?? offer.from, to: offer.alightAt ?? offer.to },
      );
      return async () => ({ kind: "claimed", claim: await send() });
    };
  }

  if (offer.kind === "rail:ticket_refund") {
    // The sold route and cap shown have to be what is signed, and a refund cap can never exceed the fare originally paid.
    if (trip.from !== offer.from || trip.to !== offer.to || offer.maxPence > trip.farePence || offer.maxPence !== offer.netRefundPence) return null;
    const ask = {
      ...(offer.outwardUsed ? { outwardUsed: true as const } : {}),
      ...(offer.serviceId === null ? {} : { serviceId: offer.serviceId }),
      ...(offer.boardAt === undefined ? {} : { boardAt: offer.boardAt }),
      ...(offer.alightAt === undefined ? {} : { alightAt: offer.alightAt }),
    };
    return async (signer, stillHere) => {
      const send = await signForRefund(ticket, ask, offer.maxPence, signer, stillHere);
      return async (keep) => {
        const receipt = await send();
        await keep({ ...ticket, ended: { how: "refunded", paidBackPence: receipt.netRefundPence } });
        return { kind: "refunded", utn: ticket.utn, netRefundPence: receipt.netRefundPence };
      };
    };
  }

  if (trip.from !== offer.from || trip.to !== offer.to || offer.maxPence !== offer.totalDuePence) return null;
  return async (signer, stillHere) => {
    const send = await signForChatChange(
      { ...ticket, trip },
      {
        date: offer.date,
        departs: offer.departs,
        arrives: offer.arrives,
        ticketCode: offer.ticketCode,
        ticketName: offer.ticketName,
        travelClass: offer.travelClass,
        newFarePence: offer.newFarePence,
        serviceId: offer.serviceId,
        ...(offer.boardAt === undefined ? {} : { boardAt: offer.boardAt }),
        ...(offer.alightAt === undefined ? {} : { alightAt: offer.alightAt }),
        ...(offer.restrictionCode === undefined ? {} : { restrictionCode: offer.restrictionCode }),
        ...(offer.legs === undefined ? {} : { legs: offer.legs }),
      },
      offer.maxPence,
      signer,
      stillHere,
    );
    return async (keep) => {
      const next = await send(keep);
      await keep({ ...ticket, ended: { how: "changed", replacedBy: next.utn } });
      return { kind: "changed", oldUtn: ticket.utn, ticket: next, totalDuePence: offer.totalDuePence };
    };
  };
}

function Settled({ locale, receipt }: { readonly locale: Locale; readonly receipt: Receipt }) {
  return (
    <>
      <Status tone="good">{receiptText(receipt, locale)}</Status>
      <Link to="/tickets" className={buttonVariants({ className: "justify-self-start" })}>
        {t(locale, "chat.sign.wallet")}
      </Link>
    </>
  );
}

function titleKey(offer: OfferItem["offer"], settled: boolean) {
  switch (offer.kind) {
    case "rail:ticket_issue":
      return settled ? "chat.sign.boughtTitle" : "chat.sign.buy";
    case "rail:delay_repay":
      return settled ? "chat.sign.claimedTitle" : "chat.sign.claim";
    case "rail:ticket_refund":
      return settled ? "chat.sign.refundedTitle" : "chat.sign.refund";
    case "rail:ticket_change":
      return settled ? "chat.sign.changedTitle" : "chat.sign.change";
  }
}

function actionLabel(offer: OfferItem["offer"], locale: Locale): string {
  switch (offer.kind) {
    case "rail:ticket_issue":
      return t(locale, "chat.sign.buyButton", { amount: formatGbp(offer.maxPence) });
    case "rail:delay_repay":
      return t(locale, "chat.sign.claimButton");
    case "rail:ticket_refund":
      return t(locale, "chat.sign.refundButton", { amount: formatGbp(offer.netRefundPence) });
    case "rail:ticket_change":
      return t(locale, "chat.sign.changeButton", { amount: formatGbp(offer.totalDuePence) });
  }
}

export function OfferCard({ locale, item }: { readonly locale: Locale; readonly item: OfferItem }) {
  const { offer, quote, id } = item;
  const { tickets, signedIn, isOffline } = useApp();
  const queryClient = useQueryClient();
  const { deals, settle } = useConcierge();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const [chosen, setChosen] = useState<SignerKind | null>(null);
  const signer = chosen ?? (hasVaultPasskey ? "vault" : "test");
  const signers: readonly SignerKind[] = hasVaultPasskey ? ["vault", "passkey", "test"] : ["passkey", "test"];
  const deal = deals[id];
  const sign = signerFor(item, tickets);
  const buying = offer.kind === "rail:ticket_issue";
  const settled = deal?.state === "settled";
  const bought = buying ? undefined : tickets?.find(({ utn }) => utn === offer.ticketUtn)?.trip;
  // The button pressed is soon gone, and the focus with it, so the card takes it first.
  const card = useRef<HTMLDivElement>(null);
  const resending = deal?.state === "refused" && deal.signed;
  // A second signature for a train or ticket whose order is unanswered could pay twice. Sending the first again cannot.
  const pendingOrders = usePendingOrders();
  const trip = buying ? tripOf(offer, quote) : null;
  const held =
    !resending &&
    deal?.state !== "signing" &&
    (buying
      ? trip !== null && pendingOrders.some((order) => isForTrain(order, trip))
      : offer.kind !== "rail:delay_repay" && pendingOrders.some((order) => order.replaces === offer.ticketUtn));

  const facts: readonly (readonly [string, string])[] = [
    [t(locale, "chat.sign.journey"), t(locale, "home.route", { from: stationName(offer.from, locale), to: stationName(offer.to, locale) })],
    ...(offer.kind === "rail:ticket_issue"
      ? [
          [t(locale, "chat.sign.train"), [longDate(offer.date, locale), quote?.departureTime].filter(Boolean).join(", ")] as const,
          ...(offer.railcard === null ? [] : [[t(locale, "chat.sign.railcard"), offer.railcard] as const]),
        ]
      : offer.kind === "rail:delay_repay"
        ? [
            [t(locale, "chat.sign.ticket"), offer.ticketUtn] as const,
            [t(locale, "chat.sign.train"), `${offer.scheduledDeparture}, ${t(locale, "darwin.late", { minutes: offer.delayMinutes })}`] as const,
            [t(locale, "chat.sign.estimate"), formatGbp(offer.estimatedRefundPence)] as const,
          ]
        : offer.kind === "rail:ticket_refund"
          ? [
              [t(locale, "chat.sign.ticket"), offer.ticketUtn] as const,
              [t(locale, "aftercare.fee"), formatGbp(offer.adminFeePence)] as const,
              [t(locale, "refund.youGet"), formatGbp(offer.netRefundPence)] as const,
            ]
          : [
              [t(locale, "chat.sign.ticket"), offer.ticketUtn] as const,
              [t(locale, "chat.sign.newTrain"), `${longDate(offer.date, locale)}, ${offer.departs} \u2013 ${offer.arrives}`] as const,
              [t(locale, "chat.sign.fare"), `${offer.ticketName} (${formatGbp(offer.newFarePence)})`] as const,
              [t(locale, "aftercare.fee"), formatGbp(offer.adminFeePence)] as const,
            ]),
    ...(settled
      ? []
      : [
          [
            t(locale, offer.kind === "rail:ticket_issue" || offer.kind === "rail:ticket_change" ? "chat.sign.most" : "chat.sign.limit"),
            formatGbp(offer.maxPence),
          ] as const,
        ]),
  ];
  const title = titleKey(offer, settled);

  return (
    <div ref={card} tabIndex={-1} data-offer={offer.kind} className="scroll-my-6 rounded-sm">
      <ChatCard title={t(locale, title)}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="m-0 min-w-0 wrap-anywhere text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        {deal?.state === "settled" ? (
          <Settled locale={locale} receipt={deal.receipt} />
        ) : held ? (
          <>
            <Status tone="busy">{t(locale, buying ? "order.held" : "aftercare.held")}</Status>
            <Link to="/tickets" className={buttonVariants({ className: "justify-self-start" })}>
              {t(locale, "order.heldLink")}
            </Link>
          </>
        ) : sign === null ? (
          <p className="text-ink">
            {t(locale, buying ? "chat.sign.noQuote" : offer.kind === "rail:delay_repay" ? "chat.sign.noTicket" : "chat.sign.noTicketAction")}
          </p>
        ) : (
          <>
            {bought !== undefined && offer.kind === "rail:delay_repay" && bought.departure !== offer.scheduledDeparture && (
              <p className="text-ink">{t(locale, "chat.sign.otherTrain", { time: bought.departure, date: longDate(bought.date, locale) })}</p>
            )}
            {offer.kind === "rail:ticket_refund" && <p className="text-ink">{t(locale, "refund.warning")}</p>}
            {offer.kind === "rail:ticket_change" && <p className="text-ink">{t(locale, "change.warning")}</p>}
            <p className="text-ui font-semibold text-danger">{t(locale, "chat.sign.test")}</p>
            {!resending && (
              <>
                <SegmentedControl
                  aria-label={t(locale, "chat.sign.with")}
                  value={signer}
                  onValueChange={setChosen}
                  options={signers.map((value) => ({ value, label: t(locale, `chat.sign.signer.${value}`) }))}
                />
                <p className="text-ui">{t(locale, `checkout.${signer}Note`)}</p>
              </>
            )}
            {deal?.state === "refused" && (
              <Problem locale={locale} error={deal.error}>
                {deal.signed && <p>{t(locale, "chat.sign.resendNote")}</p>}
              </Problem>
            )}
            <Button
              variant="primary"
              className="justify-self-start"
              disabled={isOffline || deal?.state === "signing"}
              onClick={() => {
                card.current?.focus({ preventScroll: true });
                const stillHere = sameSession(queryClient);
                return settle(id, () => sign(signer, stillHere));
              }}
            >
              <PenLine aria-hidden="true" />
              {resending ? t(locale, "chat.sign.resend") : actionLabel(offer, locale)}
            </Button>
          </>
        )}
      </ChatCard>
    </div>
  );
}
