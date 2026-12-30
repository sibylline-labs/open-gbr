/**
 * The picture, PDF and Apple Wallet pass of a ticket, made on the device from its signed barcode by
 * the same renderers the ticketing system uses, so they work without a signal. A Google Wallet pass
 * needs the gateway, which alone can sign one.
 */
import * as Effect from "effect/Effect";
import {
  buildRsps3030DisplayModel,
  buildRsps3030Pkpass,
  decodeRsps3001Type06,
  encodeAztecMatrix,
  RAILCARD_RULES,
  renderAztecSymbolSvg,
  renderRsps3030Pdf,
  RspTestSigner,
  ZERO_PENCE,
  type AztecSymbol,
  type Rsps3030Colours,
  type Rsps3030DisplayModel,
  type Rsps3030GoogleWalletPass,
  type Rsps3030RenderInput,
} from "@open-gbr/rail-core";
import { postApi } from "./api.ts";
import type { WalletTicket } from "./pwa-wallet.ts";
import { stationName } from "./stations.ts";

const verifier = new RspTestSigner();

const londonDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" });

/**
 * Printed in English whatever the page's language, as the ticket specification has it. Fails on a
 * barcode whose seal does not verify, so an altered wallet entry never becomes a ticket.
 */
async function renderInput({ payloadHex, corridorLabel, savedAtIso, trip, specimen }: WalletTicket): Promise<Rsps3030RenderInput> {
  const { payload, ...decoded } = await Effect.runPromise(decodeRsps3001Type06({ barcode: payloadHex, verifier }));
  const [labelFrom = "", labelTo = ""] = corridorLabel.split(" -> ");
  const from = trip?.from ?? labelFrom;
  const to = trip?.to ?? labelTo;
  const restrictionCode = trip?.restrictionCode ?? payload.restrictionCode;
  const itineraryLegs = trip?.legs ?? specimen?.legs;
  return {
    barcode: decoded.barcode,
    utn: decoded.utn,
    ubi: decoded.ubi,
    issuingSystemId: decoded.header.issuingSystemId,
    isAccredited: false,
    originCrs: from,
    destinationCrs: to,
    originName: stationName(from, "en-GB"),
    destinationName: stationName(to, "en-GB"),
    originNlc: payload.originNlc,
    destinationNlc: payload.destinationNlc,
    ticketTypeCode: trip?.ticketCode ?? payload.fareTicketType,
    ticketTypeName: trip?.ticketName ?? specimen?.ticketName ?? payload.fareTicketType,
    routeDescription: "Any Permitted",
    travelClass: trip?.travelClass ?? payload.travelClass,
    passengerType: payload.passengerType,
    // An open return is one ticket named by its way out, so its journey reads outward.
    couponType: trip ? (trip.couponType === "return" ? "outward" : trip.couponType) : payload.couponType,
    validFromDate: decoded.startDateIso,
    validUntilDate: decoded.startDateIso,
    purchaseDate: londonDate.format(new Date(savedAtIso)),
    ...(trip ? { departureTime: trip.departure } : {}),
    farePence: payload.purchaseDetails?.purchasePricePence ?? ZERO_PENCE,
    ...(payload.purchaseDetails?.purchaseReferenceCode
      ? { purchaseReference: payload.purchaseDetails.purchaseReferenceCode }
      : {}),
    ...(restrictionCode ? { restrictionCode } : {}),
    ...(trip?.railcard ? { railcardLabel: RAILCARD_RULES[trip.railcard].name } : {}),
    ...(itineraryLegs ? { itineraryLegs } : {}),
  };
}

export const barcodePicture = (symbol: AztecSymbol, { barcode, barcodeBackground }: Rsps3030Colours): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderAztecSymbolSvg(symbol, barcode, barcodeBackground))}`;

export async function ticketDisplay(ticket: WalletTicket): Promise<{ readonly model: Rsps3030DisplayModel; readonly barcode: string }> {
  const input = await renderInput(ticket);
  const model = buildRsps3030DisplayModel(input);
  const symbol = await Effect.runPromise(encodeAztecMatrix(input.barcode, { minEcPercent: 23 }));
  return { model, barcode: barcodePicture(symbol, model.colours) };
}

export async function ticketPdf(ticket: WalletTicket): Promise<Uint8Array> {
  return (await Effect.runPromise(renderRsps3030Pdf(await renderInput(ticket)))).bytes;
}

export async function ticketPkpass(ticket: WalletTicket): Promise<Uint8Array> {
  return (await Effect.runPromise(buildRsps3030Pkpass(await renderInput(ticket)))).bytes;
}

/** Mirrors the reply of `POST /v1/tickets/google-wallet`. */
export interface GoogleWalletReply extends Rsps3030GoogleWalletPass {
  readonly configured: boolean;
  readonly saveUrl: string | null;
}

/** A Google Wallet pass as the JSON file Google's own tools read. */
export const googleWalletJson = ({ transitClass, transitObject }: Rsps3030GoogleWalletPass): Uint8Array =>
  new TextEncoder().encode(`${JSON.stringify({ transitClass, transitObject }, null, 2)}\n`);

export async function ticketGoogleWallet(ticket: WalletTicket): Promise<GoogleWalletReply> {
  const input = await renderInput(ticket);
  const { data } = await postApi<GoogleWalletReply>("/api/tickets/google-wallet", {
    barcode233: input.barcode,
    from: input.originCrs,
    to: input.destinationCrs,
    fromName: input.originName,
    toName: input.destinationName,
    ticketName: input.ticketTypeName,
    routeDescription: input.routeDescription,
    couponType: input.couponType,
    purchaseDate: input.purchaseDate,
    ...(input.departureTime ? { departureTime: input.departureTime } : {}),
    ...(input.restrictionCode ? { restrictionCode: input.restrictionCode } : {}),
    ...(ticket.trip?.railcard ? { railcard: ticket.trip.railcard } : {}),
    ...(input.itineraryLegs ? { legs: input.itineraryLegs } : {}),
  });
  return data;
}
