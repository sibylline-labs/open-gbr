import { useBoard } from "../lib/departures.ts";
import type { StoredTrip } from "../lib/pwa-wallet.ts";
import { useDelayRepayPreference } from "../lib/use-saved.ts";

export type TicketLeg = "outward" | "return";

/** Today's trains for one leg of a ticket. Panels that ask for the same leg share one answer. */
export function useTicketBoard(
  trip: StoredTrip,
  leg: TicketLeg,
  route?: { readonly from: string; readonly to: string },
) {
  const scheme = useDelayRepayPreference().data?.scheme ?? "dr15";
  const isReturn = trip.couponType === "return";
  const [station, to] = route
    ? [route.from, route.to]
    : leg === "outward"
      ? [trip.from, trip.to]
      : [trip.to, trip.from];
  // Half of a return, rounded up as the ledger rounds it.
  const farePence = isReturn ? Math.floor((trip.farePence + 1) / 2) : trip.farePence;
  return useBoard({ station, to, farePence, ticket: isReturn ? "return" : "single", scheme });
}
