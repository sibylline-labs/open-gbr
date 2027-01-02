import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Fingerprint, KeyRound, Ticket, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { sameSession } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { buyTickets, type SeatPreferences } from "../lib/booking.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { addDays, toPlannable, type JourneySearch } from "../lib/journey-search.ts";
import { selectFare, useJourneys } from "../lib/journeys.ts";
import type { SignerKind } from "../lib/mandate-signer.ts";
import { isForTrain, OrderOpenError, usePendingOrders } from "../lib/orders.ts";
import { useVaultSigner } from "../lib/use-vault-signer.ts";
import { stationName } from "../lib/stations.ts";
import { useApp } from "./AppState.tsx";
import { JourneySummary } from "./JourneySummary.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

const SEATS = ["quiet", "table", "window", "power"] as const;
const NO_PREFERENCE: SeatPreferences = { quiet: false, table: false, window: false, power: false };

function DemoTicketModal({
  locale,
  buying,
  onConfirm,
  onCancel,
}: {
  readonly locale: Locale;
  readonly buying: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !buying) {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [buying, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !buying) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md rounded-sm border border-danger bg-ground text-ink shadow-lift"
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline-strong py-3 pr-3 pl-5">
          <div className="flex items-center gap-2.5 py-2">
            <AlertTriangle aria-hidden="true" className="size-5 shrink-0 text-danger" />
            <h2 id={titleId} className="type-h3 text-ink">
              {t(locale, "demo.modalTitle")}
            </h2>
          </div>
          <Button variant="ghost" size="icon" aria-label={t(locale, "demo.cancel")} disabled={buying} onClick={onCancel}>
            <X aria-hidden="true" />
          </Button>
        </div>
        <div id={descriptionId} className="grid gap-3 px-5 py-4 text-row text-ink-2">
          <p className="text-ink">
            <strong className="font-semibold text-danger">{t(locale, "demo.lead")}</strong> {t(locale, "demo.message")}{" "}
            <Link to="/architecture" className="font-semibold text-accent whitespace-nowrap">
              {t(locale, "demo.why")}
            </Link>
          </p>
          <p>{t(locale, "demo.detail")}</p>
        </div>
        <div className="flex flex-col-reverse gap-3 border-t border-hairline-strong px-5 py-3 sm:flex-row sm:justify-end">
          <Button variant="secondary" size="md" className="w-full sm:w-auto" disabled={buying} onClick={onCancel}>
            {t(locale, "demo.cancel")}
          </Button>
          <Button ref={confirmRef} variant="primary" size="md" className="w-full sm:w-auto" disabled={buying} onClick={onConfirm}>
            <Ticket aria-hidden="true" />
            {t(locale, "demo.confirm")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The ways to approve the purchase. */
function Buttons({
  locale,
  disabled,
  hasVaultPasskey,
  onChoose,
}: {
  readonly locale: Locale;
  readonly disabled: boolean;
  readonly hasVaultPasskey: boolean;
  readonly onChoose: (signer: SignerKind) => void;
}) {
  return (
    <>
      {hasVaultPasskey && (
        <>
          <Button variant="primary" size="lg" disabled={disabled} onClick={() => onChoose("vault")}>
            <KeyRound aria-hidden="true" />
            {t(locale, "checkout.vault")}
          </Button>
          <p className="text-ui text-ink-2">{t(locale, "checkout.vaultNote")}</p>
        </>
      )}
      <Button
        variant={hasVaultPasskey ? "secondary" : "primary"}
        size="lg"
        disabled={disabled}
        onClick={() => onChoose("test")}
      >
        <Ticket aria-hidden="true" />
        {t(locale, "checkout.test")}
      </Button>
      <p className="text-ui text-ink-2">{t(locale, "checkout.testNote")}</p>
      <Button size="lg" disabled={disabled} onClick={() => onChoose("passkey")}>
        <Fingerprint aria-hidden="true" />
        {t(locale, "checkout.passkey")}
      </Button>
      <p className="text-ui text-ink-2">{t(locale, "checkout.passkeyNote")}</p>
    </>
  );
}

/** Buys what the address names, at the price the planner gives now. The address never carries a price. */
export function Checkout({ search }: { readonly search: JourneySearch }) {
  const { locale, saveTicket, signedIn } = useApp();
  const queryClient = useQueryClient();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const nameOf = (crs: string) => stationName(crs, locale);
  const navigate = useNavigate();
  const plan = toPlannable(search);
  const { data, error, isPending } = useJourneys(plan);
  const [name, setName] = useState("");
  const [seats, setSeats] = useState(NO_PREFERENCE);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [buying, setBuying] = useState(false);
  const pendingOrders = usePendingOrders();
  const [pendingSigner, setPendingSigner] = useState<{ readonly signer: SignerKind; readonly stillHere: () => boolean } | null>(null);

  const outward = plan && selectFare(data?.data.journeys ?? [], plan, plan.out, plan.fare);
  const inward =
    plan?.type === "return"
      ? selectFare(data?.data.returnJourneys ?? [], plan, plan.back, plan.backFare)
      : null;
  const ready = plan && outward && (plan.type !== "return" || inward);

  const trains = !plan
    ? []
    : [
        { from: plan.from, to: plan.to, day: plan.date, leaves: outward?.train.departure },
        { from: plan.to, to: plan.from, day: plan.returnDate ?? plan.date, leaves: inward?.train.departure },
      ].flatMap(({ from, to, day, leaves }) => (leaves ? [{ from, to, date: addDays(day, leaves.dayOffset), departure: leaves.time }] : []));
  const held = pendingOrders.some((order) => trains.some((train) => isForTrain(order, train)));
  // The refusal locks it too: a device with no room keeps no order to do so.
  const locked = held || (refusal instanceof ApiError && refusal.code === "order_reconciling");

  const cancelModal = useCallback(() => setPendingSigner(null), []);

  if (!plan || (data && !ready)) {
    return (
      <Page title={t(locale, "checkout.heading")} lead={t(locale, "checkout.nothing")}>
        <Link to="/" className={buttonVariants({ variant: "primary" })}>
          {t(locale, "missing.cta")}
        </Link>
      </Page>
    );
  }

  const buy = async ({ signer, stillHere }: { readonly signer: SignerKind; readonly stillHere: () => boolean }) => {
    if (!outward) return;
    setRefusal(null);
    setBuying(true);
    try {
      await buyTickets({ search: plan, outward, inward, passengerName: name.trim(), seats, signer }, saveTicket, stillHere);
      setPendingSigner(null);
      await navigate({ to: "/tickets" });
    } catch (reason) {
      setPendingSigner(null);
      // The tickets page follows the order from here, and this page would only offer to pay again.
      if (reason instanceof OrderOpenError) await navigate({ to: "/tickets" });
      else setRefusal(reason);
    } finally {
      setBuying(false);
    }
  };

  return (
    <Page title={t(locale, "checkout.heading")}>
      {error && <Problem locale={locale} error={error} />}
      {isPending && (
        <Status live tone="busy">
          {t(locale, "results.searching")}
        </Status>
      )}
      {outward && (
        <div className="grid items-start gap-8 lg:grid-cols-12">
          <div className="grid min-w-0 gap-6 lg:col-span-7">
            <Card>
              <h2 className="type-h3 text-ink">{t(locale, "checkout.passenger")}</h2>
              <Field label={t(locale, "checkout.name")} description={t(locale, "checkout.nameNote")} className="mt-4">
                <Input autoComplete="name" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} />
              </Field>
            </Card>
            <Card>
              <h2 id="seats-heading" className="type-h3 text-ink">
                {t(locale, "checkout.seats")}
              </h2>
              <p className="mt-2 text-row text-ink-2">{t(locale, "checkout.seatsNote")}</p>
              <div role="group" aria-labelledby="seats-heading" className="mt-3 grid sm:grid-cols-2">
                {SEATS.map((seat) => (
                  <Checkbox
                    key={seat}
                    label={t(locale, `seat.${seat}`)}
                    checked={seats[seat]}
                    onCheckedChange={(checked) => setSeats((now) => ({ ...now, [seat]: checked === true }))}
                  />
                ))}
              </div>
            </Card>
          </div>
          <Card render={<aside />} aria-label={t(locale, "summary.heading")} className="lg:col-span-5">
            <h2 className="type-h3 text-ink">{t(locale, "summary.heading")}</h2>
            <div className="mt-4">
              <JourneySummary locale={locale} search={plan} outward={outward} inward={inward} nameOf={nameOf}>
                {refusal !== null && <Problem locale={locale} error={refusal} />}
                {held && !buying && (
                  <>
                    <Status tone="ask">{t(locale, "order.held")}</Status>
                    <Link to="/tickets" className={buttonVariants({ variant: "primary", size: "lg" })}>
                      {t(locale, "order.heldLink")}
                    </Link>
                  </>
                )}
                {(!held || buying) && (
                  <Buttons
                    locale={locale}
                    disabled={buying || locked}
                    hasVaultPasskey={hasVaultPasskey}
                    onChoose={(signer) => setPendingSigner({ signer, stillHere: sameSession(queryClient) })}
                  />
                )}
              </JourneySummary>
            </div>
          </Card>
        </div>
      )}
      {pendingSigner !== null && (
        <DemoTicketModal
          locale={locale}
          buying={buying}
          onConfirm={() => void buy(pendingSigner)}
          onCancel={cancelModal}
        />
      )}
    </Page>
  );
}
