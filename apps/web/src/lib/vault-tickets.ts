/** Turns the wallet's tickets into the vault's rows and back. A ticket that crosses either way keeps every field. */
import type { SavedTicket } from "../../../accounts/src/contract.ts";
import type { StoredTrip, WalletTicket } from "./pwa-wallet.ts";

/** The most the vault takes in one call. */
export const IMPORT_BATCH = 12;

const UTN = /^[A-Z0-9]{11}$/;

/** The row for a ticket a vault can keep, or null for one it cannot (a specimen has no journey). */
export function toSaved(ticket: WalletTicket): SavedTicket | null {
  const { trip, utn, payloadHex } = ticket;
  if (trip === undefined || !UTN.test(utn)) return null;
  const { corridorLabel, fareDisplay, watermark, savedAtIso, ended } = ticket;
  return {
    utn,
    barcode233: payloadHex,
    originCrs: trip.from,
    destCrs: trip.to,
    travelDate: trip.date,
    farePence: trip.farePence,
    meta: JSON.stringify({ corridorLabel, fareDisplay, watermark, savedAtIso, trip, ended }),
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
  const trip = notes["trip"] as StoredTrip | undefined;
  if (corridorLabel === null || fareDisplay === null || watermark === null || savedAtIso === null) return null;
  if (typeof trip !== "object" || trip === null || Number(trip.farePence) !== row.farePence) return null;
  const ended = notes["ended"] as WalletTicket["ended"];
  return {
    utn: row.utn,
    corridorLabel,
    fareDisplay,
    watermark,
    payloadHex: row.barcode233,
    savedAtIso,
    trip,
    ...(typeof ended === "object" && ended !== null ? { ended } : {}),
  };
}

/** Both lists as one, newest first. A ticket on both is the device's own copy. */
export function mergeTickets(device: readonly WalletTicket[], vault: readonly WalletTicket[]): readonly WalletTicket[] {
  const held = new Set(device.map(({ utn }) => utn));
  return [...device, ...vault.filter(({ utn }) => !held.has(utn))].toSorted((a, b) =>
    b.savedAtIso.localeCompare(a.savedAtIso),
  );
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
