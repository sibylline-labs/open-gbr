/** Turns the wallet's tickets into the vault's rows and back. A ticket that crosses either way keeps every field. */
import { pence } from "@open-gbr/rail-core";
import type { SavedTicket } from "../../../accounts/src/contract.ts";
import type { StoredTrip, WalletTicket } from "./pwa-wallet.ts";

/** The most the vault takes in one call. */
export const IMPORT_BATCH = 12;

const UTN = /^[A-Z0-9]{11}$/;

/** The row for a ticket a vault can keep, or null for one it cannot (a specimen has no journey). */
export function toSaved(ticket: WalletTicket): SavedTicket | null {
  const { trip, utn, payloadHex } = ticket;
  if (trip === undefined || !UTN.test(utn)) return null;
  const { corridorLabel, fareDisplay, watermark, savedAtIso, basketId, returnPayloadHex, ended } = ticket;
  return {
    utn,
    barcode233: payloadHex,
    originCrs: trip.from,
    destCrs: trip.to,
    travelDate: trip.date,
    farePence: trip.farePence,
    meta: JSON.stringify({
      corridorLabel,
      fareDisplay,
      watermark,
      savedAtIso,
      ...(basketId === undefined ? {} : { basketId }),
      ...(returnPayloadHex === undefined ? {} : { returnPayloadHex }),
      trip,
    }),
    ...(ended === undefined ? {} : { ended }),
  };
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The ticket a row holds, or null when its notes cannot be read. */
export function fromSaved(row: SavedTicket): WalletTicket | null {
  let notes: Record<string, unknown>;
  try {
    notes = JSON.parse(row.meta) as Record<string, unknown>;
  } catch {
    return null;
  }
  const [corridorLabel, fareDisplay, watermark, savedAtIso] = [
    text(notes["corridorLabel"]),
    text(notes["fareDisplay"]),
    text(notes["watermark"]),
    text(notes["savedAtIso"]),
  ];
  const basketId = text(notes["basketId"]);
  const returnPayloadHex = text(notes["returnPayloadHex"]);
  const trip = notes["trip"] as StoredTrip | undefined;
  if (corridorLabel === null || fareDisplay === null || watermark === null || savedAtIso === null) return null;
  if (typeof trip !== "object" || trip === null || Number(trip.farePence) !== row.farePence) return null;
  return {
    utn: row.utn,
    corridorLabel,
    fareDisplay,
    watermark,
    payloadHex: row.barcode233,
    ...(returnPayloadHex === null ? {} : { returnPayloadHex }),
    savedAtIso,
    ...(basketId === null ? {} : { basketId }),
    trip,
    ...(row.ended === undefined
      ? {}
      : {
          ended: {
            how: row.ended.how,
            ...(row.ended.paidBackPence === undefined ? {} : { paidBackPence: pence(row.ended.paidBackPence) }),
            ...(row.ended.replacedBy === undefined ? {} : { replacedBy: row.ended.replacedBy }),
          },
        }),
  };
}

const travelKey = (ticket: WalletTicket): string =>
  ticket.trip ? `${ticket.trip.date}T${ticket.trip.departure}` : ticket.savedAtIso;

/**
 * Newest purchase first, while tickets bought together in one basket stay in chronological travel order
 * (outward before return).
 */
export function orderTickets(tickets: readonly WalletTicket[]): readonly WalletTicket[] {
  const newestByBasket = new Map<string, string>();
  for (const ticket of tickets) {
    if (ticket.basketId === undefined) continue;
    const prev = newestByBasket.get(ticket.basketId);
    if (prev === undefined || ticket.savedAtIso.localeCompare(prev) > 0) {
      newestByBasket.set(ticket.basketId, ticket.savedAtIso);
    }
  }
  return tickets.toSorted((a, b) => {
    if (a.basketId !== undefined && a.basketId === b.basketId) {
      const byTravel = travelKey(a).localeCompare(travelKey(b));
      if (byTravel !== 0) return byTravel;
      const aIndex = a.trip?.passengerIndex;
      const bIndex = b.trip?.passengerIndex;
      if (aIndex !== undefined && bIndex !== undefined && aIndex !== bIndex) return aIndex - bIndex;
      return a.savedAtIso.localeCompare(b.savedAtIso);
    }
    const aGroup = a.basketId === undefined ? a.savedAtIso : (newestByBasket.get(a.basketId) ?? a.savedAtIso);
    const bGroup = b.basketId === undefined ? b.savedAtIso : (newestByBasket.get(b.basketId) ?? b.savedAtIso);
    return bGroup.localeCompare(aGroup);
  });
}

/** Both lists as one, newest purchase first and each multi-ticket basket in travel order. A ticket on both keeps the device's copy, except a vault ended state wins over live. */
export function mergeTickets(device: readonly WalletTicket[], vault: readonly WalletTicket[]): readonly WalletTicket[] {
  const vaultByUtn = new Map(vault.map((ticket) => [ticket.utn, ticket]));
  const held = new Set(device.map(({ utn }) => utn));
  const merged = device.map((ticket) => {
    if (ticket.ended !== undefined) return ticket;
    const fromVault = vaultByUtn.get(ticket.utn);
    return fromVault?.ended === undefined ? ticket : { ...ticket, ended: fromVault.ended };
  });
  return orderTickets([...merged, ...vault.filter(({ utn }) => !held.has(utn))]);
}

/** The device's tickets a vault holding `utns` does not have, in batches it takes. */
export function unsavedBatches(device: readonly WalletTicket[], utns: ReadonlySet<string>): readonly (readonly SavedTicket[])[] {
  const rows = device.flatMap((ticket) => {
    const row = toSaved(ticket);
    return row === null || utns.has(row.utn) ? [] : [row];
  });
  return Array.from({ length: Math.ceil(rows.length / IMPORT_BATCH) }, (_, at) =>
    rows.slice(at * IMPORT_BATCH, (at + 1) * IMPORT_BATCH),
  );
}
