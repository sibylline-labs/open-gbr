import { useState } from "react";
import { formatGbp, priceCorridorFromCore, type PricedCorridorResult } from "../lib/corridors.ts";
import type { WebSpecimenTicketInput, WebTamperMode } from "../lib/eticket.ts";
import { useApp } from "./AppState.tsx";
import { AztecInspector } from "./AztecInspector.tsx";
import { MandateAttackLab } from "./MandateAttackLab.tsx";
import { PragmaGraph } from "./PragmaGraph.tsx";
import { ThreatSimLab } from "./ThreatSimLab.tsx";

function toSpecimen({ corridor, legs, splitTotalPence, date, departureTime }: PricedCorridorResult): WebSpecimenTicketInput {
  const { origin, destination } = corridor;
  const leg = legs[0];
  return {
    sequence9: `${origin.crs}${destination.crs}001`,
    originNlc: origin.nlc,
    destinationNlc: destination.nlc,
    originCrs: origin.crs,
    destinationCrs: destination.crs,
    originName: origin.nameEn,
    destinationName: destination.nameEn,
    ticketTypeCode: leg?.ticketType ?? "SDS",
    ticketTypeName: leg?.ticketDescription ?? "Anytime Day Single",
    travelClass: "standard",
    couponType: "single",
    farePence: splitTotalPence,
    validFromDate: date,
    departureTime,
    ...(leg?.restrictionCode ? { restrictionCode: leg.restrictionCode } : {}),
  };
}

/** Hands-on proofs in order: real RSPS3001 tickets, real Pragma 2.0 architecture, Spend Mandate & Delay Repay ledger. */
export function Proofs() {
  const { locale, saveTicket } = useApp();
  const [ticket, setTicket] = useState(() => toSpecimen(priceCorridorFromCore("pad-cdf", "offpeak", "none")));
  const [tamper, setTamper] = useState<WebTamperMode>("none");
  return (
    <>
      <AztecInspector
        locale={locale}
        headingLevel={1}
        ticketInput={ticket}
        tamperMode={tamper}
        onInputChange={setTicket}
        onTamperChange={setTamper}
        onCacheTicket={(utn, barcode, watermark) =>
          void saveTicket({
            utn,
            corridorLabel: `${ticket.originCrs} -> ${ticket.destinationCrs}`,
            fareDisplay: formatGbp(ticket.farePence),
            watermark,
            payloadHex: barcode,
            specimen: { ticketName: ticket.ticketTypeName, ...(ticket.itineraryLegs ? { legs: ticket.itineraryLegs } : {}) },
            savedAtIso: new Date().toISOString(),
          })
        }
      />
      <PragmaGraph locale={locale} headingLevel={2} />
      <MandateAttackLab locale={locale} headingLevel={2} />
      <ThreatSimLab locale={locale} headingLevel={2} />
    </>
  );
}
