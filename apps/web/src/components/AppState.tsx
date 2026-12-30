import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { setSkin } from "@/lib/sibylline-skin";
import { isSkinName } from "@/lib/sibylline-skin-names";
import type { Locale } from "../lib/i18n.ts";
import {
  clearOfflineTickets,
  readOfflineTickets,
  registerPwaServiceWorker,
  saveOfflineTicket,
  type WalletTicket,
} from "../lib/pwa-wallet.ts";

const LOCALE_KEY = "open-gbr:locale:v1";

/** The visitor's saved language, or `null` when unset or when storage is blocked. */
function readSavedLocale(): Locale | null {
  try {
    const saved = window.localStorage.getItem(LOCALE_KEY);
    return saved === "en-GB" || saved === "cy-GB" ? saved : null;
  } catch {
    return null;
  }
}

function saveLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}

export interface AppState {
  readonly locale: Locale;
  readonly setLocale: (next: Locale) => void;
  /** Newest first. `null` until the device's storage has been read. */
  readonly tickets: readonly WalletTicket[] | null;
  readonly saveTicket: (ticket: WalletTicket) => Promise<void>;
  readonly clearTickets: () => Promise<void>;
  readonly isOffline: boolean;
}

const Context = createContext<AppState | null>(null);

export function useApp(): AppState {
  const state = useContext(Context);
  if (state === null) throw new Error("useApp needs an AppStateProvider above it");
  return state;
}

export interface AppStateProviderProps {
  readonly initialLocale?: Locale;
  readonly children: ReactNode;
}

/** What outlives a page change: the language, the wallet and whether there is a connection. */
export function AppStateProvider({ initialLocale = "en-GB", children }: AppStateProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [tickets, setTickets] = useState<readonly WalletTicket[] | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    registerPwaServiceWorker();
    setTickets(readOfflineTickets());
    const savedLocale = readSavedLocale();
    if (savedLocale) setLocaleState(savedLocale);
    // The head script applies a shared `?skin=` without saving it. Saving it here keeps it on the next page.
    const { skin } = document.documentElement.dataset;
    if (isSkinName(skin) && new URLSearchParams(window.location.search).has("skin")) setSkin(skin);

    const update = () => setIsOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const state = useMemo<AppState>(
    () => ({
      locale,
      setLocale: (next) => {
        setLocaleState(next);
        saveLocale(next);
      },
      tickets,
      saveTicket: async (ticket) => setTickets(await saveOfflineTicket(ticket)),
      clearTickets: async () => {
        await clearOfflineTickets();
        setTickets([]);
      },
      isOffline,
    }),
    [locale, tickets, isOffline],
  );
  return <Context value={state}>{children}</Context>;
}
