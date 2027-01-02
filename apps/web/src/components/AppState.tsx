import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { setSkin } from "@/lib/sibylline-skin";
import { isSkinName } from "@/lib/sibylline-skin-names";
import { accountQuery, importTickets, type Passenger, sameHandover, sessionChanged, useSameSession, vaultTicketsQuery } from "../lib/account.ts";
import type { Locale } from "../lib/i18n.ts";
import {
  clearOfflineTickets,
  readOfflineTickets,
  registerPwaServiceWorker,
  saveOfflineTicket,
  type WalletTicket,
} from "../lib/pwa-wallet.ts";
import { fromSaved, mergeTickets, toSaved, unsavedBatches } from "../lib/vault-tickets.ts";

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
  /** Newest first: this device's tickets, and a signed-in passenger's saved ones. `null` until the device's storage has been read. */
  readonly tickets: readonly WalletTicket[] | null;
  /** Whether `tickets` is everything this visitor has: the device's has been read, and a signed-in passenger's saved ones. */
  readonly ticketsComplete: boolean;
  /** Whether a passenger is signed in. `false` until that is known. */
  readonly signedIn: boolean;
  /** What was refused because the browser was signed in as someone else than the page showed, or `null`. */
  readonly replaced: unknown;
  /** The passenger a page is showing, for what it sends in their name. A refusal shows who is signed in now, and says why. */
  readonly passengerFor: (userId: Passenger["userId"]) => Passenger;
  /** What `replaced` says has been read, or is no longer so. */
  readonly forgetReplaced: () => void;
  /** Whose session the page holds. Null while signed out, and while that is not known. */
  readonly passengerId: string | null;
  /** How many of this device's tickets the account does not hold yet. Zero while signed out. */
  readonly unsaved: number;
  /** Keeps this device's tickets in the account. Resolves when they are there, rejects with the refusal. */
  readonly saveToAccount: () => Promise<void>;
  /** The account's tickets could not be read. The device's own still show. */
  readonly vaultError: unknown;
  /**
   * Also uploads it to the signed-in passenger's account, unless the session has changed by the time it arrives.
   * `deviceOnly` keeps it out of any account, for a caller that can't tell whose it is.
   */
  readonly saveTicket: (ticket: WalletTicket, options?: { readonly deviceOnly?: boolean }) => Promise<void>;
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
  const queryClient = useQueryClient();
  const { data: account } = useQuery(accountQuery);
  const signedIn = account !== undefined && account !== null;
  const [replaced, setReplaced] = useState<unknown>(null);
  const forgetReplaced = useCallback(() => setReplaced(null), []);
  // A sign-out in another tab ends the session without calling `forgetReplaced()`, so the refusal no longer holds.
  if (account === null && replaced !== null) setReplaced(null);
  const passengerFor = useCallback(
    (shown: Passenger["userId"]): Passenger => {
      const unchanged = sameHandover(queryClient);
      return {
        userId: shown,
        onReplaced: async (refusal) => {
          if (!unchanged()) return;
          setReplaced(refusal);
          // The button may have been at the foot of a long page, and what happened is said at the top.
          window.scrollTo(0, 0);
          if (queryClient.getQueryData(accountQuery.queryKey)?.userId === shown) return sessionChanged(queryClient);
        },
        onSend: forgetReplaced,
      };
    },
    [queryClient, forgetReplaced],
  );
  const userId = account?.userId;
  const passenger = useMemo(() => (userId === undefined ? null : passengerFor(userId)), [userId, passengerFor]);
  // Bound to this render's session epoch so a checkout that outlives a switch, sign-out, or re-auth skips the upload,
  // while a later checkout after the same passenger returns binds to the new epoch.
  const stillSame = useSameSession(queryClient);
  const { data: saved, error: vaultError } = useQuery({ ...vaultTicketsQuery, enabled: signedIn });
  const vaultTickets = useMemo(
    () => (saved ?? []).flatMap((row) => fromSaved(row) ?? []),
    [saved],
  );
  const batches = useMemo(
    () => (saved === undefined || tickets === null ? [] : unsavedBatches(tickets, new Set(saved.map(({ utn }) => utn)))),
    [saved, tickets],
  );
  const unsaved = batches.reduce((count, batch) => count + batch.length, 0);
  const saveToAccount = useCallback(async () => {
    if (passenger === null) return;
    try {
      for (const batch of batches) await importTickets(passenger, batch);
    } finally {
      await queryClient.invalidateQueries({ queryKey: vaultTicketsQuery.queryKey });
    }
  }, [batches, passenger, queryClient]);

  // A new device keeps the newest of the account's tickets for when there is no signal. Never adds missing ones while
  // the device holds tickets the account does not, since the device keeps only twelve; updating an already-held ticket
  // to ended replaces in place and uses no extra slot.
  useEffect(() => {
    if (tickets === null || !signedIn || saved === undefined) return;
    const byUtn = new Map(tickets.map((held) => [held.utn, held]));
    const endedOnVault = vaultTickets.flatMap((fromVault) => {
      const held = byUtn.get(fromVault.utn);
      return held !== undefined && held.ended === undefined && fromVault.ended !== undefined
        ? [{ ...held, ended: fromVault.ended }]
        : [];
    });
    const missing =
      unsaved > 0 ? [] : vaultTickets.filter(({ utn }) => !byUtn.has(utn)).slice(0, 12 - Math.min(12, tickets.length));
    const updates = [...endedOnVault, ...missing];
    if (updates.length === 0) return;
    void (async () => {
      let latest: readonly WalletTicket[] = tickets;
      for (const ticket of updates) latest = await saveOfflineTicket(ticket);
      setTickets(latest);
    })();
  }, [tickets, signedIn, saved, unsaved, vaultTickets]);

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
      tickets: tickets === null ? null : mergeTickets(tickets, signedIn ? vaultTickets : []),
      ticketsComplete: tickets !== null && (account === null || saved !== undefined),
      signedIn,
      replaced,
      passengerFor,
      forgetReplaced,
      passengerId: userId ?? null,
      unsaved,
      saveToAccount,
      vaultError: signedIn ? vaultError : null,
      saveTicket: async (ticket, { deviceOnly = false } = {}) => {
        setTickets(await saveOfflineTicket(ticket));
        // A signed-in passenger's new ticket goes to the account too. If that fails it stays on the device, and the
        // wallet offers to save it.
        const row = passenger === null || !stillSame() || deviceOnly ? null : toSaved(ticket);
        if (passenger !== null && row !== null) {
          await importTickets(passenger, [row]).then(
            () => (stillSame() ? queryClient.invalidateQueries({ queryKey: vaultTicketsQuery.queryKey }) : undefined),
            () => undefined,
          );
        }
      },
      clearTickets: async () => {
        await clearOfflineTickets();
        setTickets([]);
      },
      isOffline,
    }),
    [locale, tickets, isOffline, account, saved, signedIn, userId, passenger, stillSame, replaced, passengerFor, forgetReplaced, unsaved, saveToAccount, vaultError, vaultTickets, queryClient],
  );
  return <Context value={state}>{children}</Context>;
}
