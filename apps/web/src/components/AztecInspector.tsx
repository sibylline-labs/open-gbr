import { ArrowUpRight, BookmarkPlus, Download, FileText, WalletCards } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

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
  ["D01", "D01 Walk Up"],
  ["D10", "D10 Advance (1 leg)"],
  ["D11", "D11 Advance (2 legs)"],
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
  const TableTitle = headingLevel === 1 ? "h2" : "h3";

  return (
    <section
      id="aztec-inspector"
      aria-labelledby="aztec-heading"
      className="reg-bone border-b border-hairline py-6 lg:py-8"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="aztec-heading"
          eyebrow={t(locale, "aztec.eyebrow")}
          title={t(locale, "aztec.heading")}
          lead={t(locale, "aztec.lead")}
          level={headingLevel}
        />

        <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="w-full lg:max-w-xl">
            <SegmentedControl<WebTamperMode>
              stack
              size="sm"
              aria-label="Tamper RSPS3001 barcode"
              value={tamperMode}
              onValueChange={onTamperChange}
              options={[
                { value: "none", label: "Valid ticket" },
                { value: "mutate-base26", label: "Flip class bit" },
                { value: "forge-live-toc", label: "Forge GW TOC" },
                { value: "mutate-header-utn", label: "Tamper UTN" },
              ]}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Status
              live
              tone={inspection.valid ? "good" : "bad"}
              className="font-mono text-micro font-semibold"
            >
              {inspection.valid
                ? t(locale, "aztec.verifyPass")
                : inspection.rejectionCode
                  ? `[${inspection.rejectionCode}] ${t(locale, "aztec.verifyFail")}`
                  : t(locale, "aztec.verifyFail")}
            </Status>
            <Badge tone={inspection.valid ? "ok" : "danger"}>
              {symbol.layers}L · {symbol.size}×{symbol.size}
            </Badge>
          </div>
        </div>

        {inspection.rejectionDetail ? (
          <p className="mt-2 font-mono text-micro text-danger">{inspection.rejectionDetail}</p>
        ) : null}

        <div className="mt-4 grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
          <Card className="specimen-reticles space-y-3 lg:col-span-4">
            <div className="flex justify-center">
              {inspection.valid ? (
                <EticketHeader
                  model={model}
                  barcode={barcode}
                  barcodeAlt={`RSPS3001 Type 06 watermarked test Aztec barcode ${inspection.utn}`}
                />
              ) : (
                <div className="w-full max-w-80 rounded-sm border border-danger/40 bg-panel p-4">
                  <svg
                    role="img"
                    aria-label={`Tampered RSPS3001 Type 06 Aztec barcode ${inspection.utn} rejected by verifier`}
                    viewBox={`0 0 ${symbol.size} ${symbol.size}`}
                    className="mx-auto h-48 w-48"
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
                  <div className="mt-2 text-center font-mono text-micro font-semibold text-danger">
                    UTN {inspection.utn} · REJECTED
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 border-t border-hairline pt-3">
              <Button
                size="sm"
                variant="primary"
                disabled={downloading !== null}
                onClick={() => void handleDownloadPdf()}
              >
                <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {downloading === "pdf" ? t(locale, "aztec.downloading") : "PDF"}
              </Button>
              <Button size="sm" disabled={downloading !== null} onClick={() => void handleDownloadPkpass()}>
                <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                {downloading === "pkpass" ? t(locale, "aztec.downloading") : "Apple Pass"}
              </Button>
              <Button
                size="sm"
                disabled={downloading !== null}
                onClick={() => void handleDownloadGoogleWallet()}
              >
                <WalletCards aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                {downloading === "google" ? t(locale, "aztec.downloading") : "Google Pass"}
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  onCacheTicket(inspection.utn, inspection.barcode, inspection.watermark)
                }
              >
                <BookmarkPlus aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                Save Offline
              </Button>
            </div>

            {inspection.valid ? (
              <Disclosure summary="RSPS3030 conditions & details blocks">
                <div className="grid justify-items-center">
                  <EticketBlocks model={model} />
                </div>
              </Disclosure>
            ) : null}
          </Card>

          <Card className="space-y-3 lg:col-span-8">
            <FieldRow className="grid-cols-2 gap-x-2.5 border-b border-hairline pb-3 sm:grid-cols-5">
              <Field label="UTN (9 chars)">
                <Input
                  type="text"
                  maxLength={9}
                  value={ticketInput.sequence9}
                  onValueChange={(sequence9) => onInputChange({ ...ticketInput, sequence9 })}
                  className="font-mono uppercase tabular-nums"
                />
              </Field>
              <Field label="Fare (pence)">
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
              <Field label="Class">
                <Select<Rsps3001TravelClass>
                  value={ticketInput.travelClass}
                  onValueChange={(travelClass) => onInputChange({ ...ticketInput, travelClass })}
                  options={[
                    { value: "standard", label: "Standard (1)" },
                    { value: "first", label: "First (0)" },
                  ]}
                />
              </Field>
              <Field label="Coupon">
                <Select<CouponType>
                  value={ticketInput.couponType}
                  onValueChange={(couponType) => onInputChange({ ...ticketInput, couponType })}
                  options={COUPON_TYPES.map((value) => ({ value, label: value }))}
                />
              </Field>
              <Field label="Format" className="col-span-2 sm:col-span-1">
                <Select<Rsps3030Format>
                  value={model.format}
                  onValueChange={(format) => onInputChange(asSpecimenFormat(ticketInput, format))}
                  options={FORMATS.map(([value, label]) => ({ value, label }))}
                />
              </Field>
            </FieldRow>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-x-2.5">
                <TableTitle className="type-h3 text-ink">
                  RSPS3001 <span className="whitespace-nowrap">v{inspection.specVersion}</span>:{" "}
                  {t(locale, "aztec.decodeHeading")}
                </TableTitle>
                <span className="font-mono text-micro tabular-nums text-ink-3">
                  {inspection.barcode.length}c · 108B + SHA-256 + RSA-1024 ({inspection.keyId})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href="https://github.com/sibylline-labs/open-gbr/blob/main/packages/rail-core/src/rsps3001.ts#L1506-L1735"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-micro text-accent underline decoration-accent/50 underline-offset-4 hover:decoration-accent"
                >
                  rsps3001.ts
                  <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                </a>
                <CopyButton
                  size="sm"
                  text={inspection.barcode}
                  doneLabel={t(locale, "copy.done")}
                  refusedLabel={t(locale, "copy.refused")}
                >
                  {t(locale, "aztec.copyWire")}
                </CopyButton>
              </div>
            </div>

            <Table
              label="RSPS3001 Type 06 decoded bitfields"
              columns={["fit", "text", "fit", "long"]}
              stack="md"
              density="compact"
            >
              <TableHeader>
                <TableRow>
                  <TableHead>{t(locale, "aztec.colBits")}</TableHead>
                  <TableHead>{t(locale, "aztec.colField")}</TableHead>
                  <TableHead>{t(locale, "aztec.colHex")}</TableHead>
                  <TableHead>{t(locale, "aztec.colValue")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inspection.fields.map((row) => (
                  <TableRow key={`${row.bitRange}-${row.field}`} selected={row.tampered}>
                    <TableCell
                      label={t(locale, "aztec.colBits")}
                      className="font-mono text-micro tabular-nums text-ink-3"
                    >
                      {row.bitRange}
                    </TableCell>
                    <TableCell
                      primary
                      title={row.specRef}
                      className="text-micro font-medium text-ink"
                    >
                      {row.field}
                    </TableCell>
                    <TableCell
                      label={t(locale, "aztec.colHex")}
                      truncate
                      className="max-w-36 font-mono text-micro tabular-nums text-ink-2"
                    >
                      {row.raw}
                    </TableCell>
                    <TableCell
                      label={t(locale, "aztec.colValue")}
                      truncate
                      title={row.decoded}
                      className={
                        row.tampered
                          ? "font-mono text-micro font-semibold text-danger"
                          : "font-mono text-micro text-ink"
                      }
                    >
                      {row.decoded}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <div className="rounded-sm border border-hairline bg-sunken px-2.5 py-2 font-mono text-micro break-all text-ink-2">
              <span className="text-ink-3">WIRE ({inspection.barcode.length}c): </span>
              <span className="font-semibold text-accent">{inspection.barcode.slice(0, 15)}</span>
              {inspection.barcode.slice(15)}
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}
