/** Passenger Assist for a ticket in the wallet. The ticket's own barcode is what proves it, signed in or not. */
import { queryOptions } from "@tanstack/react-query";
import { type AssistAmend, type AssistAsk, type AssistRequest, UNKNOWN_OPERATOR } from "../../../tis/src/contract.ts";
import { callApi } from "./api.ts";
import { londonNow } from "./journey-search.ts";
import { operatorCode, RAIL_REPLACEMENT } from "./operators.ts";
import type { StoredTrip, WalletTicket } from "./pwa-wallet.ts";

const SOON_MS = 3_000;
const LATER_MS = 30_000;
/** How many quick looks a passenger gets before the page slows down. */
const QUICK_LOOKS = 20;

const call = async <T>({ payloadHex }: WalletTicket, path: string, body?: unknown): Promise<T> =>
  (
    await callApi<T>(`/api/assist${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-rail-ticket": payloadHex, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  ).data;

const isOpen = ({ status }: AssistRequest): boolean => status !== "confirmed" && status !== "cancelled";

/** A ticket's requests, newest first, read again while one is waiting. The name drops them when the session changes. */
export const assistQuery = (ticket: WalletTicket) =>
  queryOptions({
    queryKey: ["vault-assist-requests", ticket.utn],
    queryFn: () => call<readonly AssistRequest[]>(ticket, ""),
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.some(isOpen) ? (state.dataUpdateCount < QUICK_LOOKS ? SOON_MS : LATER_MS) : false,
  });

export const requestAssist = (ticket: WalletTicket, ask: AssistAsk) => call<AssistRequest>(ticket, "", ask);
export const amendAssist = (ticket: WalletTicket, requestId: string, ask: AssistAmend) =>
  call<AssistRequest>(ticket, `/${requestId}/amend`, ask);
export const cancelAssist = (ticket: WalletTicket, requestId: string) => call<AssistRequest>(ticket, `/${requestId}/cancel`, {});

/** The trains out, as the ticket was bought for them. One without them, or with a stop left out, names no company. */
export function outwardTrains({ legs = [], from, to, departure }: StoredTrip): AssistAsk["trains"] {
  const trains = legs.flatMap(({ fromCrs, toCrs, tocName, departureTime }) =>
    fromCrs === undefined || toCrs === undefined
      ? []
      : [{ from: fromCrs, to: toCrs, operator: operatorCode(tocName.replace(RAIL_REPLACEMENT, "")) ?? UNKNOWN_OPERATOR, departs: departureTime }],
  );
  return trains.length > 0 && trains.length === legs.length ? trains : [{ from, to, operator: UNKNOWN_OPERATOR, departs: departure }];
}

/** The way back is not chosen when the ticket is bought, so it is taken to be one train by the company that ran the last one out. */
export const returnTrains = (trip: StoredTrip, departs: string): AssistAsk["trains"] => [
  { from: trip.to, to: trip.from, operator: outwardTrains(trip).at(-1)!.operator, departs },
];

export function hasLeft({ date, departure }: Pick<StoredTrip, "date" | "departure">): boolean {
  const now = londonNow();
  return `${date}T${departure}` <= `${now.date}T${now.time}`;
}
