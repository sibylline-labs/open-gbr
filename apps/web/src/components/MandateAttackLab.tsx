import { AlertTriangle, ArrowUpRight, RotateCcw, Send } from "lucide-react";
import { useEffect, useState } from "react";
import {
  MANDATE_REGISTRY,
  verifyOfflineProof,
  type MandateOfflineProof,
  type MandateRegistry,
} from "@sibylline-labs/mandate";
import { formatGbp, isPence, pence, subtractPence, type Pence, ZERO_PENCE } from "@open-gbr/rail-core";
import { t, type Locale } from "../lib/i18n.ts";
import { issueScope, signMandate } from "../lib/mandate-signer.ts";
import { SectionHeading, type HeadingLevel } from "./SectionHeading.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";

export interface MandateAttackLabProps {
  readonly locale: Locale;
  readonly headingLevel: HeadingLevel;
}

type SignatureMode = "valid" | "corrupt" | "missing";

interface CorridorOption {
  readonly value: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  /** A single fare the gateway sells on every default departure (or the canonical off-peak single for PAD-CDF), paired with a cap strictly above it. */
  readonly defaultFare: Pence;
  readonly defaultCap: Pence;
}

const CORRIDORS: readonly CorridorOption[] = [
  { value: "PAD-CDF", from: "PAD", to: "CDF", label: "PAD \u2192 CDF (Cardiff)", defaultFare: pence(6020), defaultCap: pence(6500) },
  { value: "PAD-EDB", from: "PAD", to: "EDB", label: "PAD \u2192 EDB (Edinburgh)", defaultFare: pence(20480), defaultCap: pence(21000) },
  { value: "KGX-EDB", from: "KGX", to: "EDB", label: "KGX \u2192 EDB (Edinburgh)", defaultFare: pence(20480), defaultCap: pence(21000) },
  { value: "EUS-MAN", from: "EUS", to: "MAN", label: "EUS \u2192 MAN (Manchester)", defaultFare: pence(19300), defaultCap: pence(20000) },
];

const DEFAULT_CORRIDOR = CORRIDORS[0]!;

function corridorFor(value: string): CorridorOption {
  return CORRIDORS.find((c) => c.value === value) ?? DEFAULT_CORRIDOR;
}

const BROWSER_RAIL_REGISTRY: MandateRegistry = {
  ...MANDATE_REGISTRY,
  "rail:ticket_issue": {
    params: {
      crs_route: { type: "set", required: true },
      max_pence: { type: "int", required: true, min: 0, max: 100_000_000 },
    },
    role_eligible: false,
    enforcement_locus: "server",
    move_grace: null,
    internal: false,
    defaults: { exp_seconds: 900, max_depth: 2, max_uses: 1 },
    template: "Issue UK rail tickets on {crs_route} up to {max_pence} pence",
  },
};

function parsePoundsToPence(raw: string): Pence | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) return null;
  const [whole = "0", frac = ""] = trimmed.split(".");
  const amount = Number.parseInt(whole, 10) * 100 + Number.parseInt(frac.padEnd(2, "0"), 10);
  return isPence(amount) ? amount : null;
}

function penceToPoundsInput(amount: Pence): string {
  const whole = Math.floor(amount / 100);
  const rem = String(amount % 100).padStart(2, "0");
  return `${whole}.${rem}`;
}

function corruptSignature(proof: MandateOfflineProof): MandateOfflineProof {
  const sig = proof.root.webauthn.signature;
  const flip = sig.startsWith("A") ? "B" : "A";
  return {
    ...proof,
    root: {
      ...proof.root,
      webauthn: {
        ...proof.root.webauthn,
        signature: `${flip}${sig.slice(1)}`,
      },
    },
  };
}

interface LocalVerdict {
  readonly status: "pending" | "allowed" | "refused";
  readonly code: string;
  readonly reason: string;
  readonly signedScope: string;
  readonly requiredScope: string;
}

interface LiveServerResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly bodyJson: string;
}

const ONE_PENNY = pence(1);

export function MandateAttackLab({ locale, headingLevel }: MandateAttackLabProps) {
  const [capInput, setCapInput] = useState<string>(penceToPoundsInput(DEFAULT_CORRIDOR.defaultCap));
  const [signedRoute, setSignedRoute] = useState<string>(DEFAULT_CORRIDOR.value);
  const [sigMode, setSigMode] = useState<SignatureMode>("valid");

  const [fareInput, setFareInput] = useState<string>(penceToPoundsInput(DEFAULT_CORRIDOR.defaultFare));
  const [attemptRoute, setAttemptRoute] = useState<string>(DEFAULT_CORRIDOR.value);

  const [signedProof, setSignedProof] = useState<MandateOfflineProof | null>(null);
  const [verdict, setVerdict] = useState<LocalVerdict>({
    status: "pending",
    code: "signing",
    reason: "Signing ephemeral P-256 Mandate in your browser...",
    signedScope: issueScope([DEFAULT_CORRIDOR.value], DEFAULT_CORRIDOR.defaultCap),
    requiredScope: issueScope([DEFAULT_CORRIDOR.value], DEFAULT_CORRIDOR.defaultFare),
  });
  const [sending, setSending] = useState<boolean>(false);
  const [liveResult, setLiveResult] = useState<LiveServerResponse | null>(null);

  const signedCorridor = corridorFor(signedRoute);
  const attemptCorridor = corridorFor(attemptRoute);
  const capPence = parsePoundsToPence(capInput) ?? signedCorridor.defaultCap;
  const farePence = parsePoundsToPence(fareInput) ?? attemptCorridor.defaultFare;
  const signedScope = issueScope([signedRoute], capPence);
  const requiredScope = issueScope([attemptRoute], farePence);

  // Re-sign the Mandate whenever X (what the passenger signed) changes.
  useEffect(() => {
    let active = true;
    setLiveResult(null);
    if (typeof window === "undefined") return;
    void signMandate("test", signedScope, 1).then((proof) => {
      if (active) setSignedProof(proof);
    });
    return () => {
      active = false;
    };
  }, [signedScope]);

  // Re-verify using the real `@sibylline-labs/mandate` offline verifier on every X or Y edit.
  useEffect(() => {
    let active = true;
    setLiveResult(null);

    if (sigMode === "missing") {
      setVerdict({
        status: "refused",
        code: "missing_mandate",
        reason: "No signed Mandate attached — the Ticket Issuing System fails closed before issuing.",
        signedScope,
        requiredScope,
      });
      return;
    }

    if (!signedProof || typeof window === "undefined") return;

    const presented = sigMode === "corrupt" ? corruptSignature(signedProof) : signedProof;
    void verifyOfflineProof(presented, {
      registry: BROWSER_RAIL_REGISTRY,
      expectedRpId: window.location.hostname,
      expectedOrigin: window.location.origin,
      now: Math.floor(Date.now() / 1000),
      requiredScope,
    }).then((res) => {
      if (!active) return;
      if (res.ok) {
        setVerdict({
          status: "allowed",
          code: "verified",
          reason: `${formatGbp(farePence)} on ${attemptRoute} is inside your signed ${formatGbp(capPence)} ${signedRoute} Mandate. Now try adding 1p or swapping the route.`,
          signedScope,
          requiredScope,
        });
        return;
      }

      let explanation = `Refused by @sibylline-labs/mandate verifier (${res.code}).`;
      if (sigMode === "corrupt") {
        explanation = `WebAuthn P-256 signature failed verification (${res.code}) — flipping even 1 character invalidates the Mandate.`;
      } else if (farePence > capPence && attemptRoute !== signedRoute) {
        explanation = `Both fare (${formatGbp(farePence)} > ${formatGbp(capPence)}) and route (${attemptRoute} \u2260 ${signedRoute}) fall outside the signed Mandate (${res.code}).`;
      } else if (farePence > capPence) {
        const diff = subtractPence(farePence, capPence);
        explanation = `Requested ${formatGbp(farePence)} exceeds your signed ${formatGbp(capPence)} cap by ${formatGbp(diff)} (${res.code}).`;
      } else if (attemptRoute !== signedRoute) {
        explanation = `Requested route ${attemptRoute} is not in your signed route set {${signedRoute}} (${res.code}).`;
      }

      setVerdict({
        status: "refused",
        code: res.code,
        reason: explanation,
        signedScope,
        requiredScope,
      });
    });

    return () => {
      active = false;
    };
  }, [signedProof, sigMode, signedScope, requiredScope, capPence, farePence, signedRoute, attemptRoute]);

  const sendToLiveWorker = async () => {
    const corridor = corridorFor(attemptRoute);
    setSending(true);
    const started = performance.now();
    try {
      // Mint a fresh proof on valid/corrupt so repeated clicks do not hit single-use replay accidentally.
      const freshProof = sigMode === "missing" ? undefined : await signMandate("test", signedScope, 1);
      const presented =
        freshProof === undefined
          ? undefined
          : sigMode === "corrupt"
            ? corruptSignature(freshProof)
            : freshProof;

      const payload: Record<string, unknown> = {
        from: corridor.from,
        to: corridor.to,
        farePence,
        couponType: "single",
        scheme: "dr15",
      };
      if (presented !== undefined) {
        payload.mandate = presented;
      }

      const response = await fetch("/api/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      const rawText = await response.text();

      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      const compactBody =
        response.ok && parsed && typeof parsed.eticket === "object" && parsed.eticket !== null
          ? JSON.stringify(
              {
                ok: parsed.ok,
                crsRoute: parsed.crsRoute,
                fareDisplay: parsed.fareDisplay,
                bookingFeeDisplay: parsed.bookingFeeDisplay,
                utn: (parsed.eticket as Record<string, unknown>).utn,
                mandateId:
                  typeof parsed.mandate === "object" && parsed.mandate !== null
                    ? (parsed.mandate as Record<string, unknown>).mandateId
                    : undefined,
                tisService: parsed.tisService,
              },
              null,
              2,
            )
          : parsed
            ? JSON.stringify(parsed, null, 2)
            : rawText;

      const summary = response.ok
        ? `Live Cloudflare Worker accepted the request (HTTP ${response.status}) and minted a test ticket.`
        : `Live Cloudflare Worker refused the request fail-closed (HTTP ${response.status}) before touching TIS.`;

      setLiveResult({
        status: response.status,
        ok: response.ok,
        durationMs,
        summary,
        bodyJson: compactBody,
      });
    } finally {
      setSending(false);
    }
  };

  const handleSignedRouteChange = (nextRoute: string) => {
    const corridor = corridorFor(nextRoute);
    setSignedRoute(corridor.value);
    setCapInput(penceToPoundsInput(corridor.defaultCap));
    if (attemptRoute === signedRoute) {
      setAttemptRoute(corridor.value);
      setFareInput(penceToPoundsInput(corridor.defaultFare));
    }
  };

  const handleAttemptRouteChange = (nextRoute: string) => {
    const corridor = corridorFor(nextRoute);
    setAttemptRoute(corridor.value);
    setFareInput(penceToPoundsInput(corridor.defaultFare));
  };

  const applyPlusOnePenny = () => {
    // The cap moves and not the fare, which has to stay one that is sold on the signed route for the Mandate to be what refuses it.
    const signed = corridorFor(signedRoute);
    const fare = attemptRoute === signed.value && farePence > ZERO_PENCE ? farePence : signed.defaultFare;
    setSigMode("valid");
    setAttemptRoute(signed.value);
    setCapInput(penceToPoundsInput(subtractPence(fare, ONE_PENNY)));
    setFareInput(penceToPoundsInput(fare));
  };

  const applySwapRoute = () => {
    const next = corridorFor(signedRoute === "PAD-EDB" ? "KGX-EDB" : "PAD-EDB");
    setSigMode("valid");
    setAttemptRoute(next.value);
    setFareInput(penceToPoundsInput(next.defaultFare));
  };

  const applyResetValid = () => {
    setCapInput(penceToPoundsInput(DEFAULT_CORRIDOR.defaultCap));
    setSignedRoute(DEFAULT_CORRIDOR.value);
    setSigMode("valid");
    setFareInput(penceToPoundsInput(DEFAULT_CORRIDOR.defaultFare));
    setAttemptRoute(DEFAULT_CORRIDOR.value);
  };

  return (
    <section
      id="mandate-lab"
      aria-labelledby="mandate-lab-heading"
      className="reg-bone border-b border-hairline py-14 lg:py-20"
    >
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <SectionHeading
          id="mandate-lab-heading"
          eyebrow={t(locale, "proofs.mandateEyebrow")}
          title={t(locale, "proofs.mandateHeading")}
          lead={t(locale, "proofs.mandateLead")}
          level={headingLevel}
        />

        <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-6">
            <Card>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                  Step 1 · What you signed (X)
                </span>
                <Badge tone="neutral">P-256 Mandate</Badge>
              </div>
              <p className="mt-1.5 text-row text-ink-2">
                Set the maximum price and route you authorise an agent to spend.
              </p>

              <FieldRow className="mt-4 grid-cols-1 gap-x-3 sm:grid-cols-2">
                <Field label="Signed spend cap (£)">
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={capInput}
                    onValueChange={setCapInput}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Signed route">
                  <Select
                    value={signedRoute}
                    onValueChange={handleSignedRouteChange}
                    options={CORRIDORS.map((c) => ({ value: c.value, label: c.label }))}
                  />
                </Field>
              </FieldRow>

              <div className="mt-4">
                <SegmentedControl<SignatureMode>
                  aria-label="Mandate signature integrity"
                  value={sigMode}
                  onValueChange={setSigMode}
                  options={[
                    { value: "valid", label: "Valid signature" },
                    { value: "corrupt", label: "Corrupt 1 byte" },
                    { value: "missing", label: "No Mandate" },
                  ]}
                />
              </div>

              <div className="mt-4 rounded-sm bg-sunken px-3 py-2 font-mono text-micro break-all text-ink-2">
                <span className="text-ink-3">SIGNED SCOPE: </span>
                {signedScope}
              </div>
            </Card>

            <Card>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                  Step 2 · What the agent tries to buy (Y)
                </span>
                <Badge tone={verdict.status === "allowed" ? "ok" : "danger"}>
                  {verdict.status === "allowed" ? "Inside X" : "Outside X"}
                </Badge>
              </div>
              <p className="mt-1.5 text-row text-ink-2">
                Starts valid. Change the fare by even 1p, swap the destination, or tamper the
                signature.
              </p>

              <FieldRow className="mt-4 grid-cols-1 gap-x-3 sm:grid-cols-2">
                <Field label="Attempted fare (£)">
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={fareInput}
                    onValueChange={setFareInput}
                    className="font-mono tabular-nums"
                  />
                </Field>
                <Field label="Attempted route">
                  <Select
                    value={attemptRoute}
                    onValueChange={handleAttemptRouteChange}
                    options={CORRIDORS.map((c) => ({ value: c.value, label: c.label }))}
                  />
                </Field>
              </FieldRow>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="danger" onClick={applyPlusOnePenny}>
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Over cap by +1p ({formatGbp(farePence)})
                </Button>
                <Button size="sm" variant="danger" onClick={applySwapRoute}>
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Swap route
                </Button>
                <Button size="sm" variant="danger" onClick={() => setSigMode("corrupt")}>
                  <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Corrupt 1 byte
                </Button>
                <Button size="sm" onClick={applyResetValid}>
                  <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  Reset to valid
                </Button>
              </div>
            </Card>
          </div>

          <Card on="night" className="specimen-reticles flex flex-col lg:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-4">
              <span className="font-mono text-micro font-semibold uppercase tracking-wider text-accent">
                Step 3 · Real Cryptographic Verdict
              </span>
              <span className="font-mono text-micro text-ink-3">@sibylline-labs/mandate</span>
            </div>

            <div className="mt-4 rounded-sm border border-hairline bg-panel px-4 py-3.5">
              <Status
                live
                tone={
                  verdict.status === "allowed"
                    ? "good"
                    : verdict.status === "refused"
                      ? "bad"
                      : "busy"
                }
                className="font-mono font-semibold"
              >
                {verdict.status === "allowed"
                  ? "ALLOWED — Mandate covers this purchase"
                  : verdict.status === "refused"
                    ? `BLOCKED (${verdict.code})`
                    : "Verifying..."}
              </Status>
              <p className="mt-1.5 text-row text-ink-2">{verdict.reason}</p>
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-2 rounded-sm border border-hairline bg-panel p-3.5 font-mono text-micro">
              <div className="flex flex-wrap justify-between gap-2">
                <dt className="text-ink-3">Signed cap vs attempted fare</dt>
                <dd
                  className={
                    farePence <= capPence ? "tabular-nums text-ok" : "font-semibold tabular-nums text-danger"
                  }
                >
                  {formatGbp(farePence)} {farePence <= capPence ? "\u2264" : ">"} {formatGbp(capPence)}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <dt className="text-ink-3">Signed route vs attempted route</dt>
                <dd
                  className={
                    attemptRoute === signedRoute ? "text-ok" : "font-semibold text-danger"
                  }
                >
                  {attemptRoute} {attemptRoute === signedRoute ? "\u2208" : "\u2209"} {"{"}
                  {signedRoute}
                  {"}"}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <dt className="text-ink-3">Signature state</dt>
                <dd className={sigMode === "valid" ? "text-ok" : "font-semibold text-danger"}>
                  {sigMode === "valid"
                    ? "Valid P-256 assertion"
                    : sigMode === "corrupt"
                      ? "1 byte corrupted"
                      : "Omitted"}
                </dd>
              </div>
            </dl>

            <div className="mt-5 border-t border-hairline pt-5">
              <p className="text-micro text-ink-2">
                Don&rsquo;t trust client-side JS? Fire this exact payload at the live Cloudflare
                Worker (<code className="font-mono text-ink">POST /api/tickets/issue</code>) and
                check your browser&rsquo;s Network tab:
              </p>
              <Button
                variant="primary"
                className="mt-3 w-full"
                disabled={sending}
                onClick={() => void sendToLiveWorker()}
              >
                <Send aria-hidden="true" className="h-4 w-4 shrink-0" />
                {sending
                  ? "Calling live POST /api/tickets/issue..."
                  : "Send live POST /api/tickets/issue"}
              </Button>

              {liveResult ? (
                <div className="mt-4 rounded-sm border border-hairline bg-panel p-3.5 font-mono text-micro">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Status tone={liveResult.ok ? "good" : "bad"} className="font-mono font-semibold">
                      HTTP {liveResult.status}
                    </Status>
                    <span className="tabular-nums text-ink-3">{liveResult.durationMs}ms (live edge)</span>
                  </div>
                  <p className="mt-1.5 font-sans text-micro text-ink-2">{liveResult.summary}</p>
                  <pre
                    tabIndex={0}
                    aria-label="Live server response"
                    className="mt-2.5 max-h-48 overflow-auto rounded-sm bg-sunken p-2.5 text-micro text-ink"
                  >
                    {liveResult.bodyJson}
                  </pre>
                </div>
              ) : null}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-hairline pt-3 font-mono text-micro">
              <span className="text-ink-3">Enforced in production:</span>
              <a
                href="https://github.com/sibylline-labs/open-gbr/blob/main/apps/gateway/src/mandate.ts#L201-L265"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-accent underline decoration-accent/50 underline-offset-4 hover:decoration-accent"
              >
                apps/gateway/src/mandate.ts#L201-L265
                <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              </a>
              <a
                href="https://github.com/sibylline-labs/open-gbr/blob/main/apps/gateway/src/booking.ts#L679-L695"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-ink-2 underline decoration-ink-3/60 underline-offset-4 hover:text-ink"
              >
                booking.ts#L679-L695
                <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              </a>
            </div>
          </Card>
        </div>
      </div>
    </section>
  );
}
