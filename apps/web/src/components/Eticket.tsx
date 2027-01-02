/**
 * The eTicket itself, to RSPS3030 v05-02. Every word and colour comes from the shared display model,
 * so it is in English and in the specification's own colours whatever the page's language and skin.
 */
import { OPEN_GBR_MARK, type Rsps3030Caption, type Rsps3030DisplayModel, type Rsps3030TextSpan } from "@open-gbr/rail-core";
import type { ReactNode } from "react";
import { cn } from "@/lib/sibylline-cn";

const BLOCK = "w-full max-w-80 rounded-md border p-4";

const markPath = OPEN_GBR_MARK.map((line) => `M${line.map(([x, y]) => `${x} ${y}`).join("L")}`).join("");

function Caption({ label, value, className }: Rsps3030Caption & { readonly className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-micro leading-tight font-bold">{label}</dt>
      <dd className="m-0 text-ui leading-snug wrap-anywhere">{value}</dd>
    </div>
  );
}

/** Runs up the side of the barcode, where it covers neither the symbol nor a field. */
const Specimen = ({ model }: { readonly model: Rsps3030DisplayModel }) =>
  model.specimen === null ? (
    <span />
  ) : (
    <svg aria-hidden="true" viewBox="0 0 24 150" className="h-36 w-6 justify-self-center">
      <text transform="translate(19 75) rotate(-90)" textAnchor="middle" fontSize="22" fontWeight="700" fill={model.colours.specimen}>
        {model.specimen}
      </text>
    </svg>
  );

export interface EticketHeaderProps {
  readonly model: Rsps3030DisplayModel;
  /** The barcode picture, once it is drawn. */
  readonly barcode: string | undefined;
  readonly barcodeAlt: string;
  /** Section 2.1 allows the barcode at either end. The top, and as large as it goes, suits a reader. */
  readonly barcodeFirst?: boolean;
}

export function EticketHeader({ model, barcode, barcodeAlt, barcodeFirst = false }: EticketHeaderProps) {
  const { header, colours } = model;
  const size = cn("aspect-square w-full", barcodeFirst ? "max-w-80" : "max-w-40");
  return (
    <div
      lang="en-GB"
      data-format={model.format}
      className={cn(BLOCK, "grid gap-4 self-start", barcodeFirst && "max-w-md")}
      // CUSTOM_STYLE: RSPS3030 Appendix B fixes these colours in every skin.
      style={{ backgroundColor: colours.background, borderColor: colours.border, color: colours.text }}
    >
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-row font-bold whitespace-nowrap">
            <svg aria-hidden="true" viewBox="5 7 26 22" className="h-7 w-8 shrink-0" fill="none">
              <path d={markPath} stroke="currentColor" strokeWidth="2.4" />
            </svg>
            {header.startDate}
          </p>
          <p className="text-ui whitespace-nowrap">{header.journeySummary}</p>
        </div>
        <div>
          <div className="flex items-end justify-between gap-3 text-micro leading-tight font-bold">
            <p>{header.origin.name}</p>
            <p className="text-right">{header.destination.name}</p>
          </div>
          <div className="mt-0.5 grid grid-cols-[1fr_auto_1fr] items-end gap-x-2">
            <p className="text-[2.5rem] leading-none font-bold">{header.origin.crs}</p>
            <svg aria-hidden="true" viewBox="0 0 32 24" className="mb-1.5 h-6 w-8" fill="none">
              <path d="M2 12H29M19 2L29 12L19 22" stroke="currentColor" strokeWidth="3.4" />
            </svg>
            <p className="text-right text-[2.5rem] leading-none font-bold">{header.destination.crs}</p>
          </div>
        </div>
        <dl className="m-0 flex justify-between gap-4">
          <Caption {...header.ticketType} />
          <Caption {...header.route} className="text-right" />
        </dl>
        <dl className="m-0 flex justify-between gap-3">
          <Caption {...header.status} />
          {header.columns.map((column, at) => (
            <Caption
              key={column.label}
              {...column}
              className={cn("shrink-0", at === header.columns.length - 1 ? "text-right" : "text-center")}
            />
          ))}
        </dl>
      </div>
      <div
        className={cn(
          "grid items-center",
          barcodeFirst ? "-order-1 grid-cols-[1.5rem_minmax(0,1fr)_1.5rem] gap-1" : "grid-cols-[1fr_minmax(0,auto)_1fr]",
        )}
      >
        <Specimen model={model} />
        <div
          className="grid justify-items-center gap-1 border p-2"
          // CUSTOM_STYLE: scanners need the symbol on white, which Appendix B fixes too.
          style={{ backgroundColor: colours.barcodeBackground, borderColor: colours.border }}
        >
          {barcode ? <img src={barcode} alt={barcodeAlt} className={size} /> : <span className={cn(size, !barcodeFirst && "w-40")} />}
          <p className="font-mono text-row">{header.utn}</p>
        </div>
        <Specimen model={model} />
      </div>
    </div>
  );
}

function Block({ model, heading, children }: { readonly model: Rsps3030DisplayModel; readonly heading: string; readonly children: ReactNode }) {
  const { barcodeBackground, border, text } = model.colours;
  return (
    <div
      className={cn(BLOCK, "reg-paper grid gap-2.5 text-ui")}
      // CUSTOM_STYLE: RSPS3030 Appendix B fixes these colours in every skin.
      style={{ backgroundColor: barcodeBackground, borderColor: border, color: text }}
    >
      <p className="font-bold">{heading}</p>
      {children}
    </div>
  );
}

const Spans = ({ spans }: { readonly spans: readonly Rsps3030TextSpan[] }) => (
  <p className="wrap-anywhere">
    {spans.map(({ text, href }) =>
      href ? (
        <a
          key={text}
          href={href}
          className="font-medium text-accent underline decoration-accent/50 underline-offset-2 hover:text-accent-strong hover:decoration-accent"
        >
          {text}
        </a>
      ) : (
        text
      ),
    )}
  </p>
);

/** The Itinerary, Ticket Details and Contact Information Blocks. */
export function EticketBlocks({ model }: { readonly model: Rsps3030DisplayModel }) {
  const { itinerary, ticketDetails, contact } = model;
  return (
    <div lang="en-GB" className="grid w-full max-w-80 content-start gap-3">
      {itinerary && (
        <Block model={model} heading={itinerary.heading}>
          {itinerary.legs.map((leg) => (
            <p key={`${leg.departureTime}-${leg.fromName}`}>
              {leg.departureTime} {leg.tocName}
              <br />
              From {leg.fromName}
              <br />
              To {leg.toName}
              <br />
              {leg.seat}
            </p>
          ))}
        </Block>
      )}
      <Block model={model} heading={ticketDetails.heading}>
        {ticketDetails.restriction && <Spans spans={ticketDetails.restriction} />}
        <Spans spans={ticketDetails.compensation} />
        <Spans spans={ticketDetails.conditions} />
        <Spans spans={ticketDetails.refund} />
        <div>
          {ticketDetails.facts.map(({ label, value }) => (
            <p key={label}>
              {label} {value}
            </p>
          ))}
        </div>
      </Block>
      <Block model={model} heading={contact.heading}>
        <div>
          <p>{contact.name}</p>
          {contact.lines.map((line) => (
            <Spans key={line[0]?.text} spans={line} />
          ))}
        </div>
      </Block>
    </div>
  );
}
