import { AlertTriangle, BookmarkPlus, RotateCcw, ShieldAlert, ShieldCheck } from "lucide-react";
import type { CouponType, Pence } from "@open-gbr/rail-core";
import {
  encodeAndInspectRsps3001,
  type Rsps3001TicketInput,
  type TamperMutation,
  type TravelClass,
} from "../lib/rsps3001-inspector.ts";
import { t, type Locale } from "../lib/i18n.ts";

export interface AztecInspectorProps {
  readonly locale: Locale;
  readonly ticketInput: Rsps3001TicketInput;
  readonly tamper: TamperMutation;
  readonly onInputChange: (next: Rsps3001TicketInput) => void;
  readonly onTamperChange: (next: TamperMutation) => void;
  readonly onCacheTicket: (utn: string, payloadHex: string, watermark: string) => void;
}

export function AztecInspector({
  locale,
  ticketInput,
  tamper,
  onInputChange,
  onTamperChange,
  onCacheTicket,
}: AztecInspectorProps) {
  const encoded = encodeAndInspectRsps3001(ticketInput, tamper);

  return (
    <section
      id="aztec-inspector"
      aria-labelledby="aztec-heading"
      className="scroll-mt-20 border-y border-hairline bg-sunken py-20 lg:py-24"
    >
      <div className="mx-auto max-w-wide px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <p className="eyebrow eyebrow-dot">{t(locale, "aztec.eyebrow")}</p>
            <h2 id="aztec-heading" className="mt-2 font-display text-h2 text-ink">
              {t(locale, "aztec.heading")}
            </h2>
          </div>
          <div className="lg:col-span-7 lg:self-end">
            <p className="max-w-copy text-lead text-ink-2">
              {t(locale, "aztec.lead")}
            </p>
          </div>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="specimen-reticles lit rounded-xl border border-hairline-strong bg-panel p-6 lg:col-span-5">
            <div className="rounded-lg border border-danger/30 bg-danger/8 px-3 py-2 text-center font-mono text-micro font-semibold text-danger">
              {t(locale, "aztec.watermarkBanner")}
            </div>

            <div className="mt-5 flex flex-col items-center">
              <div className="relative rounded-xl border border-hairline-strong bg-sheet p-4">
                <svg
                  role="img"
                  aria-label={`RSPS3001 Type 06 watermarked test Aztec barcode ${encoded.utn}`}
                  viewBox={`0 0 ${encoded.matrixSize} ${encoded.matrixSize}`}
                  className="h-52 w-52 sm:h-56 sm:w-56"
                  shapeRendering="crispEdges"
                >
                  <rect
                    width={encoded.matrixSize}
                    height={encoded.matrixSize}
                    fill="#fdfcfb"
                  />
                  {encoded.matrix.map((row, r) =>
                    row.map((cell, c) =>
                      cell ? (
                        <rect
                          key={`${r}-${c}`}
                          x={c}
                          y={r}
                          width={1}
                          height={1}
                          fill={encoded.valid ? "#0d2e2b" : "#b92d1b"}
                        />
                      ) : null,
                    ),
                  )}
                </svg>
                <div className="mt-2 text-center font-mono text-micro font-semibold tracking-wider text-ink">
                  UTN {encoded.utn}
                </div>
              </div>

              <div
                aria-live="polite"
                className={`mt-4 flex w-full items-start gap-2.5 rounded-lg border px-3.5 py-3 text-ui ${
                  encoded.valid
                    ? "border-ok/30 bg-ok/8 text-ok"
                    : "border-danger/35 bg-danger/10 text-danger"
                }`}
              >
                {encoded.valid ? (
                  <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <div>
                  <div className="font-mono text-micro font-semibold">
                    {encoded.valid
                      ? t(locale, "aztec.verifyPass")
                      : t(locale, "aztec.verifyFail")}
                  </div>
                  {encoded.rejectionReasons.length > 0 ? (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-micro">
                      {encoded.rejectionReasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="aztec-utn"
                  className="block font-mono text-micro text-ink-3"
                >
                  {t(locale, "aztec.fieldUtn")}
                </label>
                <input
                  id="aztec-utn"
                  type="text"
                  maxLength={9}
                  value={ticketInput.sequence9}
                  onChange={(e) =>
                    onInputChange({ ...ticketInput, sequence9: e.target.value })
                  }
                  className="mt-1 h-10 w-full rounded-lg border border-hairline-strong bg-ground px-3 font-mono text-ui uppercase text-ink"
                />
              </div>

              <div>
                <label
                  htmlFor="aztec-fare"
                  className="block font-mono text-micro text-ink-3"
                >
                  {t(locale, "aztec.fieldFare")}
                </label>
                <input
                  id="aztec-fare"
                  type="number"
                  min={0}
                  max={999999}
                  step={5}
                  value={ticketInput.farePence}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    onInputChange({
                      ...ticketInput,
                      farePence: (Number.isFinite(parsed) && parsed >= 0 ? parsed : 0) as Pence,
                    });
                  }}
                  className="mt-1 h-10 w-full rounded-lg border border-hairline-strong bg-ground px-3 font-mono text-ui tabular-nums text-ink"
                />
              </div>

              <div>
                <label
                  htmlFor="aztec-class"
                  className="block font-mono text-micro text-ink-3"
                >
                  {t(locale, "aztec.fieldClass")}
                </label>
                <select
                  id="aztec-class"
                  value={ticketInput.travelClass}
                  onChange={(e) =>
                    onInputChange({
                      ...ticketInput,
                      travelClass: e.target.value as TravelClass,
                    })
                  }
                  className="mt-1 h-10 w-full rounded-lg border border-hairline-strong bg-ground px-3 text-ui text-ink"
                >
                  <option value="standard">{t(locale, "aztec.classStandard")}</option>
                  <option value="first">{t(locale, "aztec.classFirst")}</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="aztec-coupon"
                  className="block font-mono text-micro text-ink-3"
                >
                  {t(locale, "aztec.fieldCoupon")}
                </label>
                <select
                  id="aztec-coupon"
                  value={ticketInput.couponType}
                  onChange={(e) =>
                    onInputChange({
                      ...ticketInput,
                      couponType: e.target.value as CouponType,
                    })
                  }
                  className="mt-1 h-10 w-full rounded-lg border border-hairline-strong bg-ground px-3 text-ui text-ink"
                >
                  <option value="outward">outward</option>
                  <option value="return">return</option>
                  <option value="single">single</option>
                  <option value="season">season</option>
                </select>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  onTamperChange({
                    ...tamper,
                    escalateClassToFirst: true,
                  })
                }
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/8 px-3 py-1.5 text-micro font-semibold text-danger hover:bg-danger/15"
              >
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperClass")}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onTamperChange({
                    ...tamper,
                    forgeLiveTocIssuer: "GW",
                  })
                }
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/8 px-3 py-1.5 text-micro font-semibold text-danger hover:bg-danger/15"
              >
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperIssuer")}</span>
              </button>

              <button
                type="button"
                onClick={() => onTamperChange({})}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-hairline-strong bg-ground px-3 py-1.5 text-micro font-medium text-ink hover:bg-sunken"
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperReset")}</span>
              </button>
            </div>

            <div className="mt-4 border-t border-hairline pt-4">
              <button
                type="button"
                onClick={() =>
                  onCacheTicket(encoded.utn, encoded.payloadHex, encoded.watermark)
                }
                className="btn-secondary w-full"
              >
                <BookmarkPlus aria-hidden="true" className="h-4 w-4 text-gold" />
                <span>{t(locale, "aztec.saveWallet")}</span>
              </button>
            </div>
          </div>

          <div className="lit rounded-xl border border-hairline-strong bg-panel p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
              <h3 className="font-display text-h3 font-medium text-ink">
                RSPS3001 v03-00 Bitfield Decode
              </h3>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                296 bits · {encoded.payloadHex.length / 2}B payload + 8B MAC
              </span>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full border-collapse text-left text-ui">
                <thead>
                  <tr className="border-b border-hairline-strong font-mono text-micro text-ink-3">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t(locale, "aztec.colBits")}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t(locale, "aztec.colField")}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t(locale, "aztec.colHex")}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {t(locale, "aztec.colValue")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {encoded.fields.map((row) => (
                    <tr
                      key={row.bitRange}
                      className={row.tampered ? "bg-danger/8" : undefined}
                    >
                      <td className="py-2.5 pr-3 font-mono text-micro tabular-nums text-ink-3">
                        {row.bitRange}
                      </td>
                      <td className="py-2.5 pr-3 font-medium text-ink">
                        <div>{row.field}</div>
                        <div className="font-mono text-micro text-ink-3">
                          {row.specRef}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-micro tabular-nums text-ink-2">
                        {row.rawHex}
                      </td>
                      <td
                        className={`py-2.5 font-mono text-micro ${
                          row.tampered ? "font-semibold text-danger" : "text-ink"
                        }`}
                      >
                        {row.decoded}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 rounded-lg border border-hairline bg-sunken p-3 font-mono text-micro break-all text-ink-2">
              <span className="text-ink-3">HEX: </span>
              {encoded.payloadHex}
              <span className="text-gold">{encoded.macHex}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
