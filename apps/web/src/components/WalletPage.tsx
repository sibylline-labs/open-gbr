import { Link } from "@tanstack/react-router";
import { Download, FileText, Maximize2, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { downloadBytes } from "../lib/download.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { keepWalletPageOffline, type StoredTrip, type WalletTicket } from "../lib/pwa-wallet.ts";
import { stationName } from "../lib/stations.ts";
import { ticketAztec, ticketPdf, ticketPkpass } from "../lib/ticket-files.ts";
import { useApp } from "./AppState.tsx";
import { DelayClaim } from "./DelayClaim.tsx";
import { longDate } from "./JourneySummary.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet } from "@/components/ui/sheet";

function Barcode({ locale, ticket, large = false }: { readonly locale: Locale; readonly ticket: WalletTicket; readonly large?: boolean }) {
  const { data, error } = useQuery({
    queryKey: ["aztec", ticket.payloadHex],
    staleTime: Number.POSITIVE_INFINITY,
    networkMode: "always",
    queryFn: () => ticketAztec(ticket.payloadHex),
  });
  if (error) return <Problem locale={locale} error={error} />;
  // Scanners need dark bars on white, in every skin.
  return (
    <figure className="m-0 grid justify-items-center gap-3 rounded-sm border border-hairline-strong bg-[#fff] p-4">
      {data ? (
        <img
          src={data}
          alt={t(locale, "wallet.barcodeAlt", { utn: ticket.utn })}
          className={large ? "aspect-square w-full max-w-96" : "size-44"}
        />
      ) : (
        <span className={large ? "aspect-square w-full max-w-96" : "size-44"} />
      )}
      <figcaption className="text-center text-micro font-semibold text-[#8f1322]">{t(locale, "wallet.watermark")}</figcaption>
    </figure>
  );
}

function TripFacts({ locale, trip }: { readonly locale: Locale; readonly trip: StoredTrip }) {
  const seats = (["quiet", "table", "window", "power"] as const).filter((seat) => trip.seats[seat]);
  const facts = [
    [t(locale, "wallet.ticket"), `${trip.ticketName} (${trip.ticketCode})`],
    [t(locale, "wallet.class"), t(locale, `fare.${trip.travelClass}`)],
    [
      t(locale, "summary.party"),
      [
        t(locale, "party.adults", { count: trip.adults }),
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

function TicketCard({ locale, ticket }: { readonly locale: Locale; readonly ticket: WalletTicket }) {
  const { trip, utn, payloadHex } = ticket;
  const [failure, setFailure] = useState<unknown>(null);
  const save = (make: () => Promise<Uint8Array>, type: string, extension: string) => async () => {
    setFailure(null);
    try {
      downloadBytes(await make(), type, `open-gbr-${utn}.${extension}`);
    } catch (reason) {
      setFailure(reason);
    }
  };
  const heading = trip
    ? t(locale, "home.route", { from: stationName(trip.from, locale), to: stationName(trip.to, locale) })
    : ticket.corridorLabel;

  return (
    <Card render={<li />} className="list-none">
      <article aria-label={heading} className="grid gap-6 md:grid-cols-[auto_1fr]">
        <div className="grid content-start justify-items-center gap-3">
          <Barcode locale={locale} ticket={ticket} />
          <Sheet
            title={heading}
            closeLabel={t(locale, "wallet.closeBarcode")}
            className="w-screen"
            trigger={
              <Button size="sm">
                <Maximize2 aria-hidden="true" />
                {t(locale, "wallet.fullScreen")}
              </Button>
            }
          >
            <div className="mx-auto max-w-md">
              <Barcode locale={locale} ticket={ticket} large />
              <p className="mt-4 text-center font-mono text-row text-ink">{utn}</p>
            </div>
          </Sheet>
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
            <div>
              <h2 className="type-h3 text-ink">{heading}</h2>
              {trip && (
                <p className="mt-1 text-row text-ink-2">
                  {longDate(trip.date, locale)},{" "}
                  <span className="font-mono tabular-nums">
                    {trip.departure} {"\u2013"} {trip.arrival}
                  </span>
                </p>
              )}
            </div>
            <p className="type-money text-ink">{ticket.fareDisplay}</p>
          </div>
          {trip ? <TripFacts locale={locale} trip={trip} /> : <p className="text-row text-ink-2">{t(locale, "wallet.specimen")}</p>}
          <p className="font-mono text-micro text-ink-3">UTN {utn}</p>
          {trip && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={save(() => ticketPdf(payloadHex, trip), "application/pdf", "pdf")}>
                  <FileText aria-hidden="true" />
                  {t(locale, "wallet.pdf")}
                </Button>
                <Button
                  size="sm"
                  onClick={save(() => ticketPkpass(payloadHex, trip), "application/vnd.apple.pkpass", "pkpass")}
                >
                  <Download aria-hidden="true" />
                  {t(locale, "wallet.pkpass")}
                </Button>
              </div>
              {failure !== null && <Problem locale={locale} error={failure} />}
              <DelayClaim locale={locale} ticket={{ ...ticket, trip }} />
            </>
          )}
        </div>
      </article>
    </Card>
  );
}

export function WalletPage() {
  const { locale, tickets, clearTickets, isOffline } = useApp();
  const hasTickets = tickets !== null && tickets.length > 0;
  useEffect(() => {
    if (hasTickets && !isOffline && navigator.onLine) void keepWalletPageOffline();
  }, [hasTickets, isOffline]);
  return (
    <Page title={t(locale, "nav.tickets")} lead={t(locale, "wallet.lead")}>
      {tickets?.length === 0 && (
        <Card>
          <p className="text-body text-ink">{t(locale, "wallet.empty")}</p>
          <Link to="/" className={buttonVariants({ variant: "primary", className: "mt-5" })}>
            {t(locale, "missing.cta")}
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
          <Button variant="danger" onClick={clearTickets} className="mt-6">
            <Trash2 aria-hidden="true" />
            {t(locale, "wallet.clear")}
          </Button>
        </>
      )}
    </Page>
  );
}
