import { Link } from "@tanstack/react-router";
import { Download, FileText, Maximize2, Trash2, WalletCards } from "lucide-react";
import { formatGbp } from "@open-gbr/rail-core";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { sameSession } from "../lib/account.ts";
import { downloadBytes } from "../lib/download.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { usePendingOrders } from "../lib/orders.ts";
import { keepWalletPageOffline, type StoredTrip, type WalletTicket } from "../lib/pwa-wallet.ts";
import { stationName } from "../lib/stations.ts";
import {
  googleWalletJson,
  ticketDisplay,
  ticketGoogleWallet,
  ticketPdf,
  ticketPkpass,
  type TicketPortion,
} from "../lib/ticket-files.ts";
import { useApp } from "./AppState.tsx";
import { ChangeTicket } from "./ChangeTicket.tsx";
import { DelayClaim } from "./DelayClaim.tsx";
import { EticketBlocks, EticketHeader } from "./Eticket.tsx";
import { longDate } from "./JourneySummary.tsx";
import { Page } from "./Page.tsx";
import { PendingOrders } from "./PendingOrders.tsx";
import { PassengerAssist } from "./PassengerAssist.tsx";
import { Problem } from "./Problem.tsx";
import { RefundTicket } from "./RefundTicket.tsx";
import { SaveTickets } from "./SaveTickets.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet } from "@/components/ui/sheet";

/** The station to go to, when the trains on a ticket do not use the one it is sold from or to. */
function OtherStations({ locale, trip }: { readonly locale: Locale; readonly trip: StoredTrip }) {
  const first = trip.legs?.[0];
  const last = trip.legs?.at(-1);
  return (
    <>
      {first?.fromCrs && first.fromCrs !== trip.from && (
        <p className="mt-2 text-row font-semibold text-ink">
          {t(locale, "wallet.boardAt", { station: stationName(first.fromCrs, locale), time: first.departureTime })}
        </p>
      )}
      {last?.toCrs && last.toCrs !== trip.to && last.arrivalTime && (
        <p className="mt-2 text-row font-semibold text-ink">
          {t(locale, "wallet.alightAt", { station: stationName(last.toCrs, locale), time: last.arrivalTime })}
        </p>
      )}
    </>
  );
}

function TripFacts({ locale, trip }: { readonly locale: Locale; readonly trip: StoredTrip }) {
  const seats = (["quiet", "table", "window", "power"] as const).filter((seat) => trip.seats[seat]);
  const facts = [
    [t(locale, "wallet.class"), t(locale, `fare.${trip.travelClass}`)],
    [
      t(locale, "summary.party"),
      [
        ...(trip.adults > 0 ? [t(locale, "party.adults", { count: trip.adults })] : []),
        ...(trip.children > 0 ? [t(locale, "party.children", { count: trip.children })] : []),
      ].join(", "),
    ],
    ...(trip.passengerName ? [[t(locale, "checkout.name"), trip.passengerName]] : []),
    ...(seats.length > 0
      ? [[t(locale, "checkout.seats"), seats.map((seat) => t(locale, `seat.${seat}`)).join(", ")]]
      : []),
  ] as const;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-row">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-2">{label}</dt>
          <dd className="min-w-0 wrap-anywhere text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const titleId = (utn: string): string => `ticket-${utn}`;

function EticketCoupon({
  locale,
  ticket,
  portion,
  heading,
  showPortionHeading,
}: {
  readonly locale: Locale;
  readonly ticket: WalletTicket;
  readonly portion: TicketPortion;
  readonly heading: string;
  readonly showPortionHeading: boolean;
}) {
  const { utn, payloadHex, returnPayloadHex } = ticket;
  const queryClient = useQueryClient();
  const barcodeKey = portion === "return" && returnPayloadHex !== undefined ? returnPayloadHex : payloadHex;
  const { data: eticket, error } = useQuery({
    queryKey: ["eticket", portion, barcodeKey],
    staleTime: Number.POSITIVE_INFINITY,
    networkMode: "always",
    queryFn: () => ticketDisplay(ticket, portion),
  });
  const [failure, setFailure] = useState<unknown>(null);
  const [google, setGoogle] = useState<"idle" | "asking" | "unconfigured">("idle");
  const fileSuffix = returnPayloadHex === undefined ? "" : portion === "return" ? "-ret" : "-out";
  const addToGoogleWallet = async () => {
    const stillHere = sameSession(queryClient);
    setFailure(null);
    setGoogle("asking");
    try {
      const pass = await ticketGoogleWallet(ticket, portion);
      if (!stillHere()) {
        setGoogle("idle");
        return;
      }
      if (pass.saveUrl) {
        setGoogle("idle");
        window.location.assign(pass.saveUrl);
        return;
      }
      downloadBytes(googleWalletJson(pass), "application/json", `open-gbr-${utn}${fileSuffix}-google-wallet.json`);
      setGoogle("unconfigured");
    } catch (reason) {
      setGoogle("idle");
      if (stillHere()) setFailure(reason);
    }
  };
  const save = (make: (from: WalletTicket, part: TicketPortion) => Promise<Uint8Array>, type: string, extension: string) => async () => {
    setFailure(null);
    try {
      downloadBytes(await make(ticket, portion), type, `open-gbr-${utn}${fileSuffix}.${extension}`);
    } catch (reason) {
      setFailure(reason);
    }
  };
  const barcodeAlt = t(locale, "wallet.barcodeAlt", { utn });
  const portionLabel = t(locale, portion === "return" ? "results.inward" : "results.outward");

  return (
    <div data-coupon={portion} className="grid gap-4">
      {showPortionHeading && <h3 className="text-row font-semibold text-ink">{portionLabel}</h3>}
      {error && <Problem locale={locale} error={error} />}
      {eticket && (
        <div className="grid justify-center gap-3 md:grid-cols-[repeat(2,minmax(0,20rem))] md:gap-5">
          <EticketHeader {...eticket} barcodeAlt={barcodeAlt} />
          <EticketBlocks model={eticket.model} />
        </div>
      )}
      <div className="grid gap-2 sm:flex sm:flex-wrap">
        {eticket && (
          <Sheet
            title={showPortionHeading ? `${heading} \u2014 ${portionLabel}` : heading}
            closeLabel={t(locale, "wallet.closeBarcode")}
            className="w-screen"
            trigger={
              <Button size="sm" className="w-full sm:w-auto">
                <Maximize2 aria-hidden="true" />
                {t(locale, "wallet.fullScreen")}
              </Button>
            }
          >
            <div className="grid justify-items-center">
              <EticketHeader {...eticket} barcodeAlt={barcodeAlt} barcodeFirst />
            </div>
          </Sheet>
        )}
        <Button size="sm" className="w-full sm:w-auto" onClick={save(ticketPdf, "application/pdf", "pdf")}>
          <FileText aria-hidden="true" />
          {t(locale, "wallet.pdf")}
        </Button>
        <Button size="sm" className="w-full sm:w-auto" onClick={save(ticketPkpass, "application/vnd.apple.pkpass", "pkpass")}>
          <Download aria-hidden="true" />
          {t(locale, "wallet.pkpass")}
        </Button>
        <Button size="sm" className="w-full sm:w-auto" disabled={google === "asking"} onClick={() => void addToGoogleWallet()}>
          <WalletCards aria-hidden="true" />
          {t(locale, "wallet.google")}
        </Button>
      </div>
      <p role="status" className="text-row text-ink-2 empty:hidden">
        {google === "unconfigured" && t(locale, "wallet.googleUnconfigured")}
      </p>
      {failure !== null && <Problem locale={locale} error={failure} />}
    </div>
  );
}

function TicketCard({ locale, ticket }: { readonly locale: Locale; readonly ticket: WalletTicket }) {
  const { trip, utn, returnPayloadHex, ended } = ticket;
  const { saveTicket, tickets } = useApp();
  const replaces = tickets?.some((other) => other.ended?.replacedBy === utn) === true;
  // A change with no answer yet may already have voided this ticket.
  const changing = usePendingOrders().some((order) => order.replaces === utn);
  const end = async (how: NonNullable<WalletTicket["ended"]>) => {
    await saveTicket({ ...ticket, ended: how });
    // The button that was pressed goes away with its panel, and focus would go with it.
    document.getElementById(titleId(how.replacedBy ?? utn))?.focus();
  };
  const heading = trip
    ? t(locale, "home.route", { from: stationName(trip.from, locale), to: stationName(trip.to, locale) })
    : ticket.corridorLabel;
  const hasReturnCoupon = returnPayloadHex !== undefined;

  return (
    <Card render={<li />} className="list-none">
      <article aria-label={heading} className="grid gap-5">
        <div>
          <h2 id={titleId(utn)} tabIndex={-1} className="scroll-mt-28 type-h3 text-ink">
            {heading}
          </h2>
          {trip && (
            <p className="mt-1 text-row text-ink-2">
              {longDate(trip.date, locale)},{" "}
              <span className="font-mono tabular-nums">
                {trip.departure} {"\u2013"} {trip.arrival}
              </span>
              {" \u00b7 "}
              {[
                ...(trip.adults > 0 ? [t(locale, "party.adults", { count: trip.adults })] : []),
                ...(trip.children > 0 ? [t(locale, "party.children", { count: trip.children })] : []),
              ].join(", ")}
            </p>
          )}
          {trip && <OtherStations locale={locale} trip={trip} />}
        </div>
        <p role="status" className="text-body font-semibold text-ink empty:hidden">
          {ended === undefined && replaces && t(locale, "wallet.replaces")}
          {ended &&
            (ended.paidBackPence === undefined
              ? t(locale, `wallet.${ended.how}`)
              : t(locale, "wallet.refundedAmount", { amount: formatGbp(ended.paidBackPence) }))}
        </p>
        <p className="rounded-sm border border-danger/30 bg-danger/8 px-3 py-2 text-center text-ui font-semibold text-danger">
          {t(locale, "wallet.watermark")}
        </p>
        {ended === undefined && (
          <div className="grid gap-5">
            <EticketCoupon
              locale={locale}
              ticket={ticket}
              portion="outward"
              heading={heading}
              showPortionHeading={hasReturnCoupon}
            />
            {hasReturnCoupon && (
              <div className="border-t border-hairline pt-5">
                <EticketCoupon
                  locale={locale}
                  ticket={ticket}
                  portion="return"
                  heading={heading}
                  showPortionHeading
                />
              </div>
            )}
          </div>
        )}
        <div className="grid gap-4 border-t border-hairline pt-5">
          {trip ? <TripFacts locale={locale} trip={trip} /> : <p className="text-row text-ink-2">{t(locale, "wallet.specimen")}</p>}
          {trip && ended === undefined && (
            <div>
              <DelayClaim locale={locale} ticket={{ ...ticket, trip }} />
              <PassengerAssist locale={locale} ticket={{ ...ticket, trip }} />
              <RefundTicket locale={locale} ticket={{ ...ticket, trip }} end={end} held={changing} />
              <ChangeTicket locale={locale} ticket={{ ...ticket, trip }} end={end} held={changing} />
            </div>
          )}
        </div>
      </article>
    </Card>
  );
}

const takeFocus = (node: HTMLElement | null) => node?.focus();

/** Asks before clearing device-local tickets, returning focus to the trigger when cancelled. */
function ClearTickets({
  locale,
  count,
  onClear,
}: {
  readonly locale: Locale;
  readonly count: number;
  readonly onClear: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const returnFocus = useRef(false);
  const one = count === 1;
  const cancel = () => {
    if (clearing) return;
    returnFocus.current = true;
    setConfirming(false);
  };
  const confirm = async () => {
    setClearing(true);
    try {
      await onClear();
    } finally {
      setClearing(false);
      setConfirming(false);
    }
  };

  if (!confirming) {
    return (
      <Button
        variant="danger"
        className="mt-6"
        ref={(node: HTMLElement | null) => {
          if (node === null || !returnFocus.current) return;
          returnFocus.current = false;
          node.focus();
        }}
        onClick={() => setConfirming(true)}
      >
        <Trash2 aria-hidden="true" />
        {t(locale, "wallet.clear")}
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-labelledby="clear-tickets-heading"
      onKeyDown={(event) => {
        if (event.key === "Escape") cancel();
      }}
      className="mt-6 grid justify-items-start gap-4 border-t border-hairline pt-5"
    >
      <h2 id="clear-tickets-heading" tabIndex={-1} ref={takeFocus} className="text-row font-semibold text-ink">
        {one ? t(locale, "wallet.clearHeadingOne") : t(locale, "wallet.clearHeading", { count })}
      </h2>
      <p className="max-w-copy text-row text-ink-2">
        {t(locale, one ? "wallet.clearNoteOne" : "wallet.clearNote")}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button variant="danger" disabled={clearing} onClick={() => void confirm()}>
          <Trash2 aria-hidden="true" />
          {t(locale, one ? "wallet.clearConfirmOne" : "wallet.clearConfirm")}
        </Button>
        <Button disabled={clearing} onClick={cancel}>
          {t(locale, one ? "wallet.clearKeepOne" : "wallet.clearKeep")}
        </Button>
      </div>
    </div>
  );
}

export function WalletPage() {
  const { locale, tickets, clearTickets, isOffline, signedIn, vaultError } = useApp();
  const hasTickets = tickets !== null && tickets.length > 0;
  const waiting = usePendingOrders().length > 0;
  useEffect(() => {
    if (hasTickets && !isOffline && navigator.onLine) void keepWalletPageOffline();
  }, [hasTickets, isOffline]);
  return (
    <Page title={t(locale, "nav.tickets")} lead={t(locale, signedIn ? "wallet.leadAccount" : "wallet.lead")}>
      <PendingOrders locale={locale} />
      {tickets?.length === 0 && !waiting && (
        <Card>
          <p className="text-body text-ink">{t(locale, "wallet.empty")}</p>
          <Link to="/" className={buttonVariants({ variant: "primary", className: "mt-5" })}>
            {t(locale, "missing.cta")}
          </Link>
        </Card>
      )}
      {vaultError !== null && vaultError !== undefined && (
        <div className="mb-6">
          <Problem locale={locale} error={vaultError}>
            <p>{t(locale, "wallet.vaultUnavailable")}</p>
          </Problem>
        </div>
      )}
      {signedIn && <SaveTickets locale={locale} />}
      {!signedIn && hasTickets && (
        <Card className="mb-6">
          <p className="text-row text-ink-2">{t(locale, "wallet.signInPrompt")}</p>
          <Link to="/account" className={buttonVariants({ className: "mt-4" })}>
            {t(locale, "wallet.signInLink")}
          </Link>
        </Card>
      )}
      {tickets && tickets.length > 0 && (
        <>
          <ul className="grid list-none gap-5 p-0">
            {tickets.map((ticket) => (
              <TicketCard key={ticket.utn} locale={locale} ticket={ticket} />
            ))}
          </ul>
          {!signedIn && <ClearTickets locale={locale} count={tickets.length} onClear={clearTickets} />}
        </>
      )}
    </Page>
  );
}
