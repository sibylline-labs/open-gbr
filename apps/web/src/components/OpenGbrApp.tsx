import { useEffect, useState } from "react";
import {
  formatGbp,
  priceCorridor,
  type FareBand,
  type RailcardId,
} from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import {
  clearOfflineTickets,
  readOfflineTickets,
  registerPwaServiceWorker,
  saveOfflineTicket,
  type CachedOfflineTicket,
} from "../lib/pwa-wallet.ts";
import {
  encodeAndInspectRsps3001,
  type Rsps3001TicketInput,
  type TamperMutation,
} from "../lib/rsps3001-inspector.ts";
import { AztecInspector } from "./AztecInspector.tsx";
import { DarwinBoard } from "./DarwinBoard.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";
import { JourneySearch } from "./JourneySearch.tsx";
import { OfflineWalletDrawer } from "./OfflineWalletDrawer.tsx";
import { PragmaGraph } from "./PragmaGraph.tsx";
import { ReceiptBanner } from "./ReceiptBanner.tsx";
import { SixWalls } from "./SixWalls.tsx";
import { ThreatSimLab } from "./ThreatSimLab.tsx";

export interface OpenGbrAppProps {
  readonly initialLocale?: Locale;
}

export function OpenGbrApp({ initialLocale = "en-GB" }: OpenGbrAppProps) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [corridorId, setCorridorId] = useState<string>("cdf-pad");
  const [band, setBand] = useState<FareBand>("anytime");
  const [railcard, setRailcard] = useState<RailcardId>("none");

  const priced = priceCorridor(corridorId, band, railcard);

  const [ticketInput, setTicketInput] = useState<Rsps3001TicketInput>(() => ({
    sequence9: "CDF2PAD01",
    originNlc: priced.corridor.origin.nlc,
    destinationNlc: priced.corridor.destination.nlc,
    originCrs: priced.corridor.origin.crs,
    destinationCrs: priced.corridor.destination.crs,
    travelClass: "standard",
    couponType: "outward",
    farePence: priced.itinerary.totalPence,
    validDaysSinceEpoch: 10955,
  }));
  const [tamper, setTamper] = useState<TamperMutation>({});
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

  const syncCorridorToAztec = (nextCorridorId: string, nextBand: FareBand, nextRailcard: RailcardId) => {
    const nextPriced = priceCorridor(nextCorridorId, nextBand, nextRailcard);
    setTicketInput({
      sequence9: `${nextPriced.corridor.origin.crs}${nextPriced.corridor.destination.crs}001`,
      originNlc: nextPriced.corridor.origin.nlc,
      destinationNlc: nextPriced.corridor.destination.nlc,
      originCrs: nextPriced.corridor.origin.crs,
      destinationCrs: nextPriced.corridor.destination.crs,
      travelClass: "standard",
      couponType: nextBand === "advance" ? "single" : "outward",
      farePence: nextPriced.itinerary.totalPence,
      validDaysSinceEpoch: 10955,
    });
    setTamper({});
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

  const handleRailcardChange = (nextRailcard: RailcardId) => {
    setRailcard(nextRailcard);
    syncCorridorToAztec(corridorId, band, nextRailcard);
  };

  const handleInspectTicket = () => {
    syncCorridorToAztec(corridorId, band, railcard);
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
    const encoded = encodeAndInspectRsps3001(ticketInput, {});
    handleCacheTicket(encoded.utn, encoded.payloadHex, encoded.watermark);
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
                  savedRecently={savedRecently}
                  onCorridorChange={handleCorridorChange}
                  onBandChange={handleBandChange}
                  onRailcardChange={handleRailcardChange}
                  onInspectTicket={handleInspectTicket}
                  onSaveOffline={handleSaveCurrentJourneyOffline}
                />
              </div>

              <div className="lg:col-span-5">
                <DarwinBoard locale={locale} priced={priced} />
              </div>
            </div>
          </div>
        </section>

        <AztecInspector
          locale={locale}
          ticketInput={ticketInput}
          tamper={tamper}
          onInputChange={setTicketInput}
          onTamperChange={setTamper}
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
