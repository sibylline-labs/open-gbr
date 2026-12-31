import {
  AlertTriangle,
  BookmarkPlus,
  Download,
  FileText,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  WalletCards,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type CouponType,
  type Rsps3001TravelClass,
  type Rsps3030Format,
  ZERO_PENCE,
  isPence,
} from "@open-gbr/rail-core";
import { downloadBytes } from "../lib/download.ts";
import {
  asSpecimenFormat,
  buildSyncSpecimenPreview,
  generateSpecimenGoogleWalletPass,
  generateSpecimenPdf,
  generateSpecimenPkpass,
  inspectSpecimenTicket,
  specimenDisplay,
  type SpecimenInspectionState,
  type WebSpecimenTicketInput,
  type WebTamperMode,
} from "../lib/eticket.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { barcodePicture, googleWalletJson } from "../lib/ticket-files.ts";
import { EticketBlocks, EticketHeader } from "./Eticket.tsx";
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

export interface AztecInspectorProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
  readonly ticketInput: WebSpecimenTicketInput;
  readonly tamperMode: WebTamperMode;
  readonly onInputChange: (next: WebSpecimenTicketInput) => void;
  readonly onTamperChange: (next: WebTamperMode) => void;
  readonly onCacheTicket: (utn: string, barcode: string, watermark: string) => void;
}

const COUPON_TYPES: readonly CouponType[] = ["outward", "return", "single", "season"];

const FORMATS = [
  ["D01", "aztec.formatD01"],
  ["D10", "aztec.formatD10"],
  ["D11", "aztec.formatD11"],
] as const;

const TAMPERS = [
  ["mutate-base26", "aztec.tamperClass"],
  ["forge-live-toc", "aztec.tamperIssuer"],
  ["mutate-header-utn", "aztec.tamperUtn"],
] as const;

export function AztecInspector({
  locale,
  headingLevel,
  ticketInput,
  tamperMode,
  onInputChange,
  onTamperChange,
  onCacheTicket,
}: AztecInspectorProps) {
  const [inspection, setInspection] = useState<SpecimenInspectionState>(() =>
    buildSyncSpecimenPreview(ticketInput),
  );
  const [downloading, setDownloading] = useState<"pdf" | "pkpass" | "google" | null>(null);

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
      downloadBytes(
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
      downloadBytes(
        artifact.bytes,
        "application/vnd.apple.pkpass",
        `open-gbr-specimen-${artifact.utn}.pkpass`,
      );
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadGoogleWallet = async () => {
    setDownloading("google");
    try {
      const pass = await generateSpecimenGoogleWalletPass(ticketInput);
      downloadBytes(
        googleWalletJson(pass),
        "application/json",
        `open-gbr-specimen-${pass.transitObject.barcode.alternateText}-google-wallet.json`,
      );
    } finally {
      setDownloading(null);
    }
  };

  const symbol = inspection.aztecSymbol;
  const model = useMemo(() => specimenDisplay(ticketInput, inspection), [ticketInput, inspection]);
  const barcode = useMemo(() => barcodePicture(symbol, model.colours), [symbol, model]);

  return (
    <section
      id="aztec-inspector"
      aria-labelledby="aztec-heading"
      className="border-y border-hairline bg-sunken py-14 lg:py-24"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="aztec-heading"
          eyebrow={t(locale, "aztec.eyebrow")}
          title={t(locale, "aztec.heading")}
          lead={t(locale, "aztec.lead")}
          level={headingLevel}
        />

        <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <Card className="specimen-reticles lg:col-span-5">
            <div className="rounded-sm border border-danger/30 bg-danger/8 px-3 py-2 text-center font-mono text-micro font-semibold text-danger">
              {t(locale, "aztec.watermarkBanner")}
            </div>

            <div className="mt-5 flex flex-col items-center">
              {inspection.valid && (
                <EticketHeader
                  model={model}
                  barcode={barcode}
                  barcodeAlt={`RSPS3001 Type 06 watermarked test Aztec barcode ${inspection.utn}`}
                />
              )}
              <div className={inspection.valid ? "mt-1" : "rounded-sm border border-hairline-strong bg-panel p-4"}>
                {!inspection.valid && (
                  <svg
                    role="img"
                    aria-label={`Tampered RSPS3001 Type 06 Aztec barcode ${inspection.utn} rejected by verifier`}
                    viewBox={`0 0 ${symbol.size} ${symbol.size}`}
                    className="mx-auto h-52 w-52 sm:h-56 sm:w-56"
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
                className={`mt-4 flex w-full items-start gap-2.5 rounded-sm border px-3.5 py-3 text-ui ${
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

            {inspection.valid && (
              <div className="mt-5 grid justify-items-center">
                <EticketBlocks model={model} />
              </div>
            )}

            <Field label={t(locale, "aztec.fieldFormat")} className="mt-5">
              <Select<Rsps3030Format>
                value={model.format}
                onValueChange={(format) => onInputChange(asSpecimenFormat(ticketInput, format))}
                options={FORMATS.map(([value, labelKey]) => ({ value, label: t(locale, labelKey) }))}
              />
            </Field>
            <FieldRow className="mt-3 grid-cols-2 gap-x-3">
              <Field label={t(locale, "aztec.fieldUtn")}>
                <Input
                  type="text"
                  maxLength={9}
                  value={ticketInput.sequence9}
                  onValueChange={(sequence9) => onInputChange({ ...ticketInput, sequence9 })}
                  className="font-mono uppercase tabular-nums"
                />
              </Field>
              <Field label={t(locale, "aztec.fieldFare")}>
                <Input
                  type="number"
                  min={0}
                  max={999999}
                  step={5}
                  value={String(ticketInput.farePence)}
                  onValueChange={(text) => {
                    const parsed = Number.parseInt(text, 10);
                    onInputChange({
                      ...ticketInput,
                      farePence: isPence(parsed) ? parsed : ZERO_PENCE,
                    });
                  }}
                />
              </Field>
              <Field label={t(locale, "aztec.fieldClass")}>
                <Select<Rsps3001TravelClass>
                  value={ticketInput.travelClass}
                  onValueChange={(travelClass) => onInputChange({ ...ticketInput, travelClass })}
                  options={[
                    { value: "standard", label: t(locale, "aztec.classStandard") },
                    { value: "first", label: t(locale, "aztec.classFirst") },
                  ]}
                />
              </Field>
              <Field label={t(locale, "aztec.fieldCoupon")}>
                <Select<CouponType>
                  value={ticketInput.couponType}
                  onValueChange={(couponType) => onInputChange({ ...ticketInput, couponType })}
                  options={COUPON_TYPES.map((value) => ({ value, label: value }))}
                />
              </Field>
            </FieldRow>

            <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {TAMPERS.map(([mode, labelKey]) => (
                <Button
                  key={mode}
                  variant="danger"
                  size="sm"
                  className="aria-pressed:border-notice aria-pressed:bg-notice aria-pressed:text-notice-ink"
                  aria-pressed={tamperMode === mode}
                  onClick={() => onTamperChange(mode)}
                >
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  {t(locale, labelKey)}
                </Button>
              ))}
              <Button size="sm" onClick={() => onTamperChange("none")}>
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {t(locale, "aztec.tamperReset")}
              </Button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-2 border-t border-hairline pt-5">
              <Button
                variant="primary"
                disabled={downloading !== null}
                onClick={() => void handleDownloadPdf()}
              >
                <FileText aria-hidden="true" className="h-4 w-4 shrink-0" />
                {downloading === "pdf" ? t(locale, "aztec.downloading") : t(locale, "aztec.downloadPdf")}
              </Button>
              <Button disabled={downloading !== null} onClick={() => void handleDownloadPkpass()}>
                <Download aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
                {downloading === "pkpass"
                  ? t(locale, "aztec.downloading")
                  : t(locale, "aztec.downloadPkpass")}
              </Button>
              <Button disabled={downloading !== null} onClick={() => void handleDownloadGoogleWallet()}>
                <WalletCards aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
                {downloading === "google"
                  ? t(locale, "aztec.downloading")
                  : t(locale, "aztec.downloadGoogleWallet")}
              </Button>
              <Button
                onClick={() =>
                  onCacheTicket(inspection.utn, inspection.barcode, inspection.watermark)
                }
              >
                <BookmarkPlus aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />
                {t(locale, "aztec.saveWallet")}
              </Button>
            </div>
          </Card>

          <Card className="lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
              <h3 className="type-h3 text-ink">
                RSPS3001 <span className="whitespace-nowrap">v{inspection.specVersion}</span>:{" "}
                {t(locale, "aztec.decodeHeading")}
              </h3>
              <span className="font-mono text-micro tabular-nums text-ink-3">
                {inspection.barcode.length} chars · 108B payload + 8B SHA-256 + RSA-1024 ({inspection.keyId})
              </span>
            </div>

            <div className="mt-4">
              <table className="w-full border-collapse text-left text-ui">
                <thead>
                  <tr className="border-b border-hairline-strong font-mono text-micro text-ink-3">
                    <th scope="col" className="py-2 pr-3 font-medium max-sm:hidden">
                      {t(locale, "aztec.colBits")}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t(locale, "aztec.colField")}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium max-sm:hidden">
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
                      className={row.tampered ? "bg-danger/8 align-top" : "align-top"}
                    >
                      <td className="py-2.5 pr-3 font-mono text-micro tabular-nums text-ink-3 max-sm:hidden">
                        {row.bitRange}
                      </td>
                      <td className="py-2.5 pr-3 font-medium text-ink">
                        <div>{row.field}</div>
                        <div className="font-mono text-micro text-ink-3">
                          <span className="sm:hidden">
                            {t(locale, "aztec.colBits")} {row.bitRange} ·{" "}
                          </span>
                          {row.specRef}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-micro wrap-anywhere tabular-nums text-ink-2 max-sm:hidden">
                        {row.raw}
                      </td>
                      <td
                        className={`py-2.5 font-mono text-micro wrap-anywhere ${
                          row.tampered ? "font-semibold text-danger" : "text-ink"
                        }`}
                      >
                        {row.decoded}
                        <div className="mt-1 font-normal text-ink-3 sm:hidden">
                          {t(locale, "aztec.colHex")}: {row.raw}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 rounded-sm border border-hairline bg-sunken p-3 font-mono text-micro break-all text-ink-2">
              <span className="text-ink-3">TYPE-06 WIRE ({inspection.barcode.length}c): </span>
              <span className="font-semibold text-accent">{inspection.barcode.slice(0, 15)}</span>
              {inspection.barcode.slice(15)}
            </div>
            <CopyButton
              size="sm"
              className="mt-3"
              text={inspection.barcode}
              doneLabel={t(locale, "copy.done")}
              refusedLabel={t(locale, "copy.refused")}
            >
              {t(locale, "aztec.copyWire")}
            </CopyButton>
          </Card>
        </div>
      </div>
    </section>
  );
}
