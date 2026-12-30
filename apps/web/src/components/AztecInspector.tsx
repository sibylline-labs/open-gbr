import {
  AlertTriangle,
  BookmarkPlus,
  Download,
  FileText,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { CouponType, Pence, Rsps3001TravelClass } from "@open-gbr/rail-core";
import {
  buildSyncSpecimenPreview,
  generateSpecimenPdf,
  generateSpecimenPkpass,
  inspectSpecimenTicket,
  type SpecimenInspectionState,
  type WebSpecimenTicketInput,
  type WebTamperMode,
} from "../lib/eticket.ts";
import { t, type Locale } from "../lib/i18n.ts";

export interface AztecInspectorProps {
  readonly locale: Locale;
  readonly ticketInput: WebSpecimenTicketInput;
  readonly tamperMode: WebTamperMode;
  readonly onInputChange: (next: WebSpecimenTicketInput) => void;
  readonly onTamperChange: (next: WebTamperMode) => void;
  readonly onCacheTicket: (utn: string, barcode: string, watermark: string) => void;
}

function triggerBrowserDownload(bytes: Uint8Array, mimeType: string, filename: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function AztecInspector({
  locale,
  ticketInput,
  tamperMode,
  onInputChange,
  onTamperChange,
  onCacheTicket,
}: AztecInspectorProps) {
  const [inspection, setInspection] = useState<SpecimenInspectionState>(() =>
    buildSyncSpecimenPreview(ticketInput),
  );
  const [downloading, setDownloading] = useState<"pdf" | "pkpass" | null>(null);

  useEffect(() => {
    let active = true;
    void inspectSpecimenTicket(ticketInput, tamperMode).then((next) => {
      if (active) setInspection(next);
    });
    return () => {
      active = false;
    };
  }, [ticketInput, tamperMode]);

  const handleDownloadPdf = async () => {
    setDownloading("pdf");
    try {
      const artifact = await generateSpecimenPdf(ticketInput);
      triggerBrowserDownload(
        artifact.bytes,
        "application/pdf",
        `open-gbr-specimen-${artifact.utn}.pdf`,
      );
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadPkpass = async () => {
    setDownloading("pkpass");
    try {
      const artifact = await generateSpecimenPkpass(ticketInput);
      triggerBrowserDownload(
        artifact.bytes,
        "application/vnd.apple.pkpass",
        `open-gbr-specimen-${artifact.utn}.pkpass`,
      );
    } finally {
      setDownloading(null);
    }
  };

  const symbol = inspection.aztecSymbol;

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
                {inspection.valid && inspection.aztecSvg ? (
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(inspection.aztecSvg)}`}
                    alt={`RSPS3001 Type 06 watermarked test Aztec barcode ${inspection.utn}`}
                    className="h-60 w-60 object-contain sm:h-64 sm:w-64"
                  />
                ) : (
                  <svg
                    role="img"
                    aria-label={`Tampered RSPS3001 Type 06 Aztec barcode ${inspection.utn} rejected by verifier`}
                    viewBox={`0 0 ${symbol.size} ${symbol.size}`}
                    className="h-52 w-52 sm:h-56 sm:w-56"
                    shapeRendering="crispEdges"
                  >
                    <rect width={symbol.size} height={symbol.size} fill="#fdfcfb" />
                    {symbol.matrix.map((row, r) =>
                      row.map((cell, c) =>
                        cell ? (
                          <rect
                            key={`${r}-${c}`}
                            x={c}
                            y={r}
                            width={1}
                            height={1}
                            fill="#b92d1b"
                          />
                        ) : null,
                      ),
                    )}
                  </svg>
                )}
                <div className="mt-2 text-center font-mono text-micro font-semibold tracking-wider text-ink">
                  UTN {inspection.utn} · UBI {inspection.ubi}
                </div>
                <div className="mt-0.5 text-center font-mono text-micro text-ink-3">
                  ISO/IEC 24778 Full {symbol.layers}L ({symbol.size}×{symbol.size}) · EC{" "}
                  {symbol.ecPercent}%
                </div>
              </div>

              <div
                aria-live="polite"
                className={`mt-4 flex w-full items-start gap-2.5 rounded-lg border px-3.5 py-3 text-ui ${
                  inspection.valid
                    ? "border-ok/30 bg-ok/8 text-ok"
                    : "border-danger/35 bg-danger/10 text-danger"
                }`}
              >
                {inspection.valid ? (
                  <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <div>
                  <div className="font-mono text-micro font-semibold">
                    {inspection.valid
                      ? t(locale, "aztec.verifyPass")
                      : t(locale, "aztec.verifyFail")}
                  </div>
                  {inspection.rejectionCode ? (
                    <p className="mt-1 font-mono text-micro">
                      [{inspection.rejectionCode}] {inspection.rejectionDetail}
                    </p>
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
                      travelClass: e.target.value as Rsps3001TravelClass,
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
                aria-pressed={tamperMode === "mutate-base26"}
                onClick={() => onTamperChange("mutate-base26")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/8 px-3 py-1.5 text-micro font-semibold text-danger hover:bg-danger/15"
              >
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperClass")}</span>
              </button>

              <button
                type="button"
                aria-pressed={tamperMode === "forge-live-toc"}
                onClick={() => onTamperChange("forge-live-toc")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/8 px-3 py-1.5 text-micro font-semibold text-danger hover:bg-danger/15"
              >
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperIssuer")}</span>
              </button>

              <button
                type="button"
                aria-pressed={tamperMode === "mutate-header-utn"}
                onClick={() => onTamperChange("mutate-header-utn")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/8 px-3 py-1.5 text-micro font-semibold text-danger hover:bg-danger/15"
              >
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperUtn")}</span>
              </button>

              <button
                type="button"
                onClick={() => onTamperChange("none")}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-hairline-strong bg-ground px-3 py-1.5 text-micro font-medium text-ink hover:bg-sunken"
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{t(locale, "aztec.tamperReset")}</span>
              </button>
            </div>

            <div className="mt-4 space-y-2 border-t border-hairline pt-4">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={downloading !== null}
                  onClick={() => void handleDownloadPdf()}
                  className="btn-primary w-full text-micro"
                >
                  <FileText aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {downloading === "pdf"
                      ? t(locale, "aztec.downloading")
                      : t(locale, "aztec.downloadPdf")}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={downloading !== null}
                  onClick={() => void handleDownloadPkpass()}
                  className="btn-secondary w-full text-micro"
                >
                  <Download aria-hidden="true" className="h-4 w-4 text-gold" />
                  <span>
                    {downloading === "pkpass"
                      ? t(locale, "aztec.downloading")
                      : t(locale, "aztec.downloadPkpass")}
                  </span>
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  onCacheTicket(inspection.utn, inspection.barcode, inspection.watermark)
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
                FOIA RSPS3001 v{inspection.specVersion} Bitfield Decode
              </h3>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                {inspection.barcode.length} chars · 108B payload + 8B SHA-256 + RSA-1024 ({inspection.keyId})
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
                  {inspection.fields.map((row) => (
                    <tr
                      key={`${row.bitRange}-${row.field}`}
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
                        {row.raw}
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
              <span className="text-ink-3">TYPE-06 WIRE ({inspection.barcode.length}c): </span>
              <span className="font-semibold text-gold">{inspection.barcode.slice(0, 15)}</span>
              {inspection.barcode.slice(15)}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
