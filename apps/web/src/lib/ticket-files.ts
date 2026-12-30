/**
 * The picture, PDF and Apple Wallet pass of an issued ticket, made on the device from its signed
 * barcode by the same renderers the ticketing system uses, so they work without a signal.
 */
import * as Effect from "effect/Effect";
import {
  buildRsps3030Pkpass,
  decodeRsps3001Type06,
  renderRsps3001AztecSvg,
  renderRsps3030Pdf,
  RspTestSigner,
  ZERO_PENCE,
  type Rsps3030RenderInput,
} from "@open-gbr/rail-core";
import type { StoredTrip } from "./pwa-wallet.ts";
import { stationName } from "./stations.ts";

const verifier = new RspTestSigner();

/** Fails on a barcode whose seal does not verify, so an altered wallet entry never becomes a ticket. */
const readBarcode = (barcode: string) => Effect.runPromise(decodeRsps3001Type06({ barcode, verifier }));

export async function ticketAztec(barcode: string): Promise<string> {
  const decoded = await readBarcode(barcode);
  const { svg } = await Effect.runPromise(
    renderRsps3001AztecSvg({
      barcode: decoded.barcode,
      utn: decoded.utn,
      issuingSystemId: decoded.header.issuingSystemId,
      isAccredited: false,
    }),
  );
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Printed in English whatever the page's language, as the ticket specification has it. */
async function renderInput(barcode: string, trip: StoredTrip): Promise<Rsps3030RenderInput> {
  const { payload, ...decoded } = await readBarcode(barcode);
  return {
    barcode: decoded.barcode,
    utn: decoded.utn,
    ubi: decoded.ubi,
    issuingSystemId: decoded.header.issuingSystemId,
    isAccredited: false,
    originCrs: trip.from,
    destinationCrs: trip.to,
    originName: stationName(trip.from, "en-GB"),
    destinationName: stationName(trip.to, "en-GB"),
    originNlc: payload.originNlc,
    destinationNlc: payload.destinationNlc,
    ticketTypeCode: trip.ticketCode,
    ticketTypeName: trip.ticketName,
    routeDescription: "Any permitted",
    travelClass: trip.travelClass,
    passengerType: payload.passengerType,
    couponType: trip.couponType,
    validFromDate: decoded.startDateIso,
    validUntilDate: decoded.startDateIso,
    departureTime: trip.departure,
    farePence: payload.purchaseDetails?.purchasePricePence ?? ZERO_PENCE,
    ...(trip.railcard ? { railcardLabel: trip.railcard } : {}),
  };
}

export async function ticketPdf(barcode: string, trip: StoredTrip): Promise<Uint8Array> {
  return (await Effect.runPromise(renderRsps3030Pdf(await renderInput(barcode, trip)))).bytes;
}

export async function ticketPkpass(barcode: string, trip: StoredTrip): Promise<Uint8Array> {
  return (await Effect.runPromise(buildRsps3030Pkpass(await renderInput(barcode, trip)))).bytes;
}
