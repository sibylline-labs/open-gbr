import { useEffect, useState } from "react";
import {
  DEFAULT_TRAVEL_DATE,
  formatGbp,
  mapGatewayDelayRepayPayload,
  mapGatewayJourneyPayload,
  priceCorridorFromCore,
  type DepartureBoardRow,
  type FareBand,
  type PricedCorridorResult,
  type RailcardSelection,
} from "../lib/corridors.ts";
import {
  inspectSpecimenTicket,
  type WebSpecimenTicketInput,
  type WebTamperMode,
} from "../lib/eticket.ts";
import { t, type Locale } from "../lib/i18n.ts";
import {
  clearOfflineTickets,
  readOfflineTickets,
  registerPwaServiceWorker,
  saveOfflineTicket,
  type CachedOfflineTicket,
} from "../lib/pwa-wallet.ts";
import { AztecInspector } from "./AztecInspector.tsx";
import { DarwinBoard } from "./DarwinBoard.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";
import { JourneySearch, type DataSourceMode } from "./JourneySearch.tsx";
import { OfflineWalletDrawer } from "./OfflineWalletDrawer.tsx";
import { PragmaGraph } from "./PragmaGraph.tsx";
import { ReceiptBanner } from "./ReceiptBanner.tsx";
import { SixWalls } from "./SixWalls.tsx";
import { ThreatSimLab } from "./ThreatSimLab.tsx";

export interface OpenGbrAppProps {
  readonly initialLocale?: Locale;
}

function buildTicketInputFromPriced(priced: PricedCorridorResult): WebSpecimenTicketInput {
  const firstLeg = priced.legs[0];
  return {
    sequence9: `${priced.corridor.origin.crs}${priced.corridor.destination.crs}001`,
    originNlc: priced.corridor.origin.nlc,
    destinationNlc: priced.corridor.destination.nlc,
    originCrs: priced.corridor.origin.crs,
    destinationCrs: priced.corridor.destination.crs,
    originName: priced.corridor.origin.nameEn,
    destinationName: priced.corridor.destination.nameEn,
    ticketTypeCode: firstLeg?.ticketType ?? "SDS",
    ticketTypeName: firstLeg?.ticketDescription ?? "Anytime Day Single",
    travelClass: "standard",
    couponType: priced.band === "advance" ? "single" : "outward",
    farePence: priced.splitTotalPence,
    validFromDate: priced.date,
    departureTime: priced.departureTime,
    ...(firstLeg?.restrictionCode ? { restrictionCode: firstLeg.restrictionCode } : {}),
    ...(priced.railcard !== "none" ? { railcardLabel: priced.railcard } : {}),
  };
}

export function OpenGbrApp({ initialLocale = "en-GB" }: OpenGbrAppProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [corridorId, setCorridorId] = useState<string>("pad-cdf");
  const [band, setBand] = useState<FareBand>("offpeak");
  const [railcard, setRailcard] = useState<RailcardSelection>("none");

  const corePriced = priceCorridorFromCore(corridorId, band, railcard, DEFAULT_TRAVEL_DATE);
  const [livePriced, setLivePriced] = useState<PricedCorridorResult | null>(null);
  const [liveDepartures, setLiveDepartures] = useState<readonly DepartureBoardRow[] | null>(null);
  const [dataSource, setDataSource] = useState<DataSourceMode>("rail-core-local-fallback");
  const [departuresSource, setDeparturesSource] = useState<DataSourceMode>(
    "rail-core-local-fallback",
  );

  const priced = livePriced ?? corePriced;

  const [ticketInput, setTicketInput] = useState<WebSpecimenTicketInput>(() =>
    buildTicketInputFromPriced(corePriced),
  );
  const [tamperMode, setTamperMode] = useState<WebTamperMode>("none");
  const [walletOpen, setWalletOpen] = useState<boolean>(false);
  const [cachedTickets, setCachedTickets] = useState<readonly CachedOfflineTicket[]>([]);
  const [savedRecently, setSavedRecently] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  useEffect(() => {
    registerPwaServiceWorker();
    setCachedTickets(readOfflineTickets());
    if (typeof navigator !== "undefined") {
      setIsOffline(!navigator.onLine);
    }
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  // Fetch real BFF `/api/journeys/search` and `/api/stations/:crs/delay-repay` on client mount & filter changes.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const controller = new AbortController();
    const fallback = priceCorridorFromCore(corridorId, band, railcard, DEFAULT_TRAVEL_DATE);
    const qs = new URLSearchParams({
      from: fallback.corridor.origin.crs,
      to: fallback.corridor.destination.crs,
      date: fallback.date,
      departAfter: fallback.corridor.departAfterByBand[band],
    });
    if (railcard !== "none") {
      qs.set("railcard", railcard);
    }

    const loadFromBff = async () => {
      try {
        const res = await fetch(`/api/journeys/search?${qs.toString()}`, {
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
        const sourceHeader = res.headers.get("x-open-gbr-source");
        if (res.ok) {
          const payload: unknown = await res.json();
          const mapped = mapGatewayJourneyPayload(
            fallback.corridor,
            band,
            railcard,
            fallback.date,
            payload,
            fallback,
          );
          if (mapped) {
            setLivePriced(mapped);
          }
          setDataSource(
            sourceHeader === "gateway-live" ? "gateway-live" : "rail-core-local-fallback",
          );

          const repayQs = new URLSearchParams({
            to: fallback.corridor.destination.crs,
            fare_pence: String(mapped?.splitTotalPence ?? fallback.splitTotalPence),
            ticket: "single",
            scheme: fallback.corridor.scheme,
            rows: "6",
          });
          const depRes = await fetch(
            `/api/stations/${encodeURIComponent(fallback.corridor.origin.crs)}/delay-repay?${repayQs.toString()}`,
            {
              headers: { accept: "application/json" },
              signal: controller.signal,
            },
          );
          if (depRes.ok) {
            const depPayload: unknown = await depRes.json();
            const mappedDeps = mapGatewayDelayRepayPayload(fallback.corridor.scheme, depPayload);
            if (mappedDeps) {
              setLiveDepartures(mappedDeps);
              setDeparturesSource(
                depRes.headers.get("x-open-gbr-source") === "gateway-live"
                  ? "gateway-live"
                  : "rail-core-local-fallback",
              );
            } else {
              setDeparturesSource("rail-core-local-fallback");
            }
          } else {
            setDeparturesSource("rail-core-local-fallback");
          }
        }
      } catch {
        // Offline or aborted fetch: keep deterministic @open-gbr/rail-core view cleanly.
      }
    };

    void loadFromBff();
    return () => controller.abort();
  }, [corridorId, band, railcard]);

  const syncCorridorToAztec = (
    nextCorridorId: string,
    nextBand: FareBand,
    nextRailcard: RailcardSelection,
  ) => {
    const nextPriced = priceCorridorFromCore(
      nextCorridorId,
      nextBand,
      nextRailcard,
      DEFAULT_TRAVEL_DATE,
    );
    setLivePriced(null);
    setLiveDepartures(null);
    setDeparturesSource("rail-core-local-fallback");
    setTicketInput(buildTicketInputFromPriced(nextPriced));
    setTamperMode("none");
    setSavedRecently(false);
  };

  const handleCorridorChange = (id: string) => {
    setCorridorId(id);
    syncCorridorToAztec(id, band, railcard);
  };

  const handleBandChange = (nextBand: FareBand) => {
    setBand(nextBand);
    syncCorridorToAztec(corridorId, nextBand, railcard);
  };

  const handleRailcardChange = (nextRailcard: RailcardSelection) => {
    setRailcard(nextRailcard);
    syncCorridorToAztec(corridorId, band, nextRailcard);
  };

  const handleInspectTicket = () => {
    setTicketInput(buildTicketInputFromPriced(priced));
    setTamperMode("none");
    if (typeof document !== "undefined") {
      document.getElementById("aztec-inspector")?.scrollIntoView({ behavior: "smooth" });
    }
  };

  const handleCacheTicket = (utn: string, payloadHex: string, watermark: string) => {
    const label = `${priced.corridor.origin.crs} -> ${priced.corridor.destination.crs}`;
    void saveOfflineTicket({
      utn,
      corridorLabel: label,
      fareDisplay: formatGbp(ticketInput.farePence),
      watermark,
      payloadHex,
      savedAtIso: new Date().toISOString(),
    }).then((next) => {
      setCachedTickets(next);
      setSavedRecently(true);
    });
  };

  const handleSaveCurrentJourneyOffline = () => {
    void inspectSpecimenTicket(ticketInput, "none").then((encoded) => {
      handleCacheTicket(encoded.utn, encoded.barcode, encoded.watermark);
    });
  };

  const handleClearWallet = () => {
    void clearOfflineTickets().then(() => {
      setCachedTickets([]);
      setSavedRecently(false);
    });
  };

  return (
    <div id="top" className="site paper-bed relative min-h-screen text-ink">
      <a href="#main-content" className="skip-link">
        {t(locale, "a11y.skipToMain")}
      </a>

      <Header
        locale={locale}
        onLocaleChange={setLocale}
        cachedCount={cachedTickets.length}
        isOffline={isOffline}
        onOpenWallet={() => setWalletOpen(true)}
      />

      <ReceiptBanner locale={locale} />

      <main id="main-content">
        <section
          id="split-fares"
          aria-labelledby="hero-heading"
          className="relative overflow-hidden py-14 lg:py-20"
        >
          <div
            aria-hidden="true"
            className="paper-grid pointer-events-none absolute inset-0 z-0"
          />
          <div className="relative z-10 mx-auto max-w-wide px-6 lg:px-10">
            <div className="max-w-4xl">
              <p className="eyebrow eyebrow-dot">{t(locale, "hero.eyebrow")}</p>
              <h1
                id="hero-heading"
                className="mt-4 font-display text-display font-medium text-ink"
              >
                {t(locale, "hero.titleLead")}{" "}
                <em className="italic text-gold">{t(locale, "hero.titleAccent")}</em>
                {t(locale, "hero.titleTail")}
              </h1>
              <p className="mt-5 max-w-copy text-lead text-ink-2">
                {t(locale, "hero.subtitle")}
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <JourneySearch
                  locale={locale}
                  corridorId={corridorId}
                  band={band}
                  railcard={railcard}
                  priced={priced}
                  dataSource={dataSource}
                  savedRecently={savedRecently}
                  onCorridorChange={handleCorridorChange}
                  onBandChange={handleBandChange}
                  onRailcardChange={handleRailcardChange}
                  onInspectTicket={handleInspectTicket}
                  onSaveOffline={handleSaveCurrentJourneyOffline}
                />
              </div>

              <div className="lg:col-span-5">
                <DarwinBoard
                  locale={locale}
                  priced={priced}
                  departures={liveDepartures}
                  dataSource={departuresSource}
                />
              </div>
            </div>
          </div>
        </section>

        <AztecInspector
          locale={locale}
          ticketInput={ticketInput}
          tamperMode={tamperMode}
          onInputChange={setTicketInput}
          onTamperChange={setTamperMode}
          onCacheTicket={handleCacheTicket}
        />

        <ThreatSimLab locale={locale} />

        <PragmaGraph locale={locale} />

        <SixWalls locale={locale} />
      </main>

      <Footer locale={locale} />

      <OfflineWalletDrawer
        locale={locale}
        open={walletOpen}
        tickets={cachedTickets}
        onClose={() => setWalletOpen(false)}
        onClear={handleClearWallet}
      />
    </div>
  );
}
