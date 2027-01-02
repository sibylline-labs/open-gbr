/**
 * One conversation with the concierge, for the drawer and `/support` alike.
 *
 * Invariants:
 *  - It lives in this page's memory, above both, so closing the drawer neither loses an answer nor offers a signed purchase again.
 *  - It ends with the session it was held in, since it can name that passenger's tickets. Its answer is dropped, its
 *    signatures are forgotten, and nothing still on its way may write to the next one.
 *  - Every change of passenger starts a new session with the concierge.
 *  - A signature goes from `signForTrip` or `signForClaim` straight to the ticket route. It is never part of a question.
 *  - When no reply comes to a signed request, the same signature is sent again and no new one is made.
 */
import { createContext, type ReactNode, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatGbp, type Pence } from "@open-gbr/rail-core";
import type { RouteContext } from "../../../../chat/src/contract.ts";
import { ApiError } from "../../lib/api.ts";
import type { ClaimReceipt } from "../../lib/booking.ts";
import { askConcierge, messagesFor, type Mode, newTurn, type Turn, withEvent } from "../../lib/chat.ts";
import { OrderOpenError } from "../../lib/orders.ts";
import type { WalletTicket } from "../../lib/pwa-wallet.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { useApp } from "../AppState.tsx";
import { claimOutcome } from "../DelayClaim.tsx";

export type Receipt =
  | { readonly kind: "bought"; readonly ticket: WalletTicket }
  | { readonly kind: "claimed"; readonly claim: ClaimReceipt }
  | { readonly kind: "refunded"; readonly utn: string; readonly netRefundPence: Pence }
  | { readonly kind: "changed"; readonly oldUtn: string; readonly ticket: WalletTicket; readonly totalDuePence: Pence };

export function receiptText(receipt: Receipt, locale: Locale): string {
  switch (receipt.kind) {
    case "bought":
      return t(locale, "chat.sign.bought", { utn: receipt.ticket.utn });
    case "claimed":
      return claimOutcome(receipt.claim, locale);
    case "refunded":
      return t(locale, "chat.sign.refunded", { utn: receipt.utn, amount: formatGbp(receipt.netRefundPence) });
    case "changed":
      return t(locale, "chat.sign.changed", { oldUtn: receipt.oldUtn, utn: receipt.ticket.utn });
  }
}

/** What became of an offer. `signed` says a signature was made and no answer to it is known. */
export type Deal =
  | { readonly state: "signing" }
  | { readonly state: "refused"; readonly error: unknown; readonly signed: boolean }
  | { readonly state: "settled"; readonly receipt: Receipt };

/** Sends what was signed. A ticket it buys goes to `keep` before the order is let go. */
export type Send = (keep: (ticket: WalletTicket) => Promise<void>) => Promise<Receipt>;

export interface Concierge {
  readonly turns: readonly Turn[];
  readonly deals: Readonly<Record<string, Deal>>;
  readonly mode: Mode | null;
  /** Questions the conversation has left, once an answer has said. */
  readonly turnsLeft: number | null;
  readonly answering: boolean;
  readonly draft: string;
  readonly setDraft: (draft: string) => void;
  readonly ask: (question: string, route: RouteContext) => void;
  readonly stop: () => void;
  /** Asks the last question again in place of the answer that failed. */
  readonly retry: (route: RouteContext) => void;
  readonly restart: () => void;
  /** Signs an offer with `sign`, and sends what it signed. */
  readonly settle: (offerId: string, sign: () => Promise<Send>) => Promise<void>;
}

const Context = createContext<Concierge | null>(null);

export function useConcierge(): Concierge {
  const state = useContext(Context);
  if (state === null) throw new Error("useConcierge needs a ConciergeProvider above it");
  return state;
}

/** What is still on its way in one conversation. It is let go whole when the conversation ends. */
const pending = () => ({ settling: new Set<string>(), unanswered: new Map<string, Send>() });

/** The server may have acted on a request it did not answer. */
const isUnanswered = (error: unknown): boolean =>
  error instanceof OrderOpenError || !(error instanceof ApiError) || error.status >= 500 || error.code === "order_reconciling";

export function ConciergeProvider({ children }: { readonly children: ReactNode }) {
  const { locale, saveTicket, passengerId } = useApp();
  const [turns, setTurns] = useState<readonly Turn[]>([]);
  const [deals, setDeals] = useState<Readonly<Record<string, Deal>>>({});
  const [mode, setMode] = useState<Mode | null>(null);
  const [turnsLeft, setTurnsLeft] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const session = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const held = useRef(pending());
  const passenger = useRef(passengerId);

  const end = useCallback(() => {
    running.current?.abort();
    session.current = null;
    held.current = pending();
    setTurns([]);
    setDeals({});
    setTurnsLeft(null);
  }, []);

  // Before the next paint, so the next passenger is never shown the last one's words.
  useLayoutEffect(() => {
    const was = passenger.current;
    if (was === passengerId) return;
    passenger.current = passengerId;
    // Signing in keeps what was asked while signed out: it was nobody else's.
    if (was === null) {
      session.current = null;
      setTurnsLeft(null);
      return;
    }
    end();
    setDraft("");
    setMode(null);
  }, [passengerId, end]);

  const start = useCallback(
    async (before: readonly Turn[], question: string, route: RouteContext) => {
      running.current?.abort();
      const controller = new AbortController();
      running.current = controller;
      session.current ??= crypto.randomUUID();
      const turn = newTurn(crypto.randomUUID(), question);
      setTurns([...before, turn]);
      const change = (next: (now: Turn) => Turn) =>
        setTurns((now) => now.map((each) => (each.id === turn.id ? next(each) : each)));
      try {
        await askConcierge(
          { sessionId: session.current, messages: messagesFor(before, question), locale, route },
          (event) => {
            if (controller.signal.aborted) return;
            if (event.type === "open") setMode(event.mode);
            if (event.type === "done") setTurnsLeft(event.turnsLeft);
            change((now) => withEvent(now, event));
          },
          controller.signal,
        );
      } catch (error) {
        change((now) => (controller.signal.aborted ? { ...now, state: "stopped" } : { ...now, state: "failed", error }));
      } finally {
        if (running.current === controller) running.current = null;
      }
    },
    [locale],
  );

  const settle = useCallback(
    async (offerId: string, sign: () => Promise<Send>) => {
      const mine = held.current;
      const asker = passenger.current;
      if (mine.settling.has(offerId)) return;
      mine.settling.add(offerId);
      const become = (deal: Deal) => {
        if (held.current === mine) setDeals((now) => ({ ...now, [offerId]: deal }));
      };
      become({ state: "signing" });
      try {
        const send = mine.unanswered.get(offerId) ?? (await sign());
        // A passkey prompt can outlast the conversation, and what it signed is then not sent.
        if (held.current !== mine) return;
        mine.unanswered.set(offerId, send);
        // Paid for, so the device keeps it whoever is here now. Only the passenger who bought it gets it in an account.
        const receipt = await send((ticket) => saveTicket(ticket, { deviceOnly: passenger.current !== asker }));
        mine.unanswered.delete(offerId);
        become({ state: "settled", receipt });
      } catch (error) {
        if (!isUnanswered(error)) mine.unanswered.delete(offerId);
        become({ state: "refused", error, signed: mine.unanswered.has(offerId) });
      } finally {
        mine.settling.delete(offerId);
      }
    },
    [saveTicket],
  );

  const answering = turns.at(-1)?.state === "answering";
  const state = useMemo<Concierge>(
    () => ({
      turns,
      deals,
      mode,
      turnsLeft,
      answering,
      draft,
      setDraft,
      ask: (question, route) => {
        const asked = question.trim();
        if (asked !== "" && !answering) void start(turns, asked, route);
      },
      stop: () => running.current?.abort(),
      retry: (route) => {
        const last = turns.at(-1);
        if (last === undefined || answering) return;
        // An answer whose offer was acted on stays, as the record of it.
        const acted = last.items.some(({ id }) => Object.hasOwn(deals, id));
        void start(acted ? turns : turns.slice(0, -1), last.question, route);
      },
      restart: end,
      settle,
    }),
    [turns, deals, mode, turnsLeft, answering, draft, start, settle, end],
  );
  return <Context value={state}>{children}</Context>;
}
