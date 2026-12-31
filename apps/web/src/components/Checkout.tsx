import { Link, useNavigate } from "@tanstack/react-router";
import { Fingerprint, KeyRound, Ticket } from "lucide-react";
import { useState } from "react";
import { buyTickets, type SeatPreferences } from "../lib/booking.ts";
import { t } from "../lib/i18n.ts";
import { toPlannable, type JourneySearch } from "../lib/journey-search.ts";
import { selectFare, useJourneys } from "../lib/journeys.ts";
import type { SignerKind } from "../lib/mandate-signer.ts";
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

/** Buys what the address names, at the price the planner gives now. The address never carries a price. */
export function Checkout({ search }: { readonly search: JourneySearch }) {
  const { locale, saveTicket, signedIn } = useApp();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const nameOf = (crs: string) => stationName(crs, locale);
  const navigate = useNavigate();
  const plan = toPlannable(search);
  const { data, error, isPending } = useJourneys(plan);
  const [name, setName] = useState("");
  const [seats, setSeats] = useState(NO_PREFERENCE);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [buying, setBuying] = useState(false);

  const outward = plan && selectFare(data?.data.journeys ?? [], plan.type, plan.out, plan.fare);
  const inward =
    plan?.type === "return"
      ? selectFare(data?.data.returnJourneys ?? [], plan.type, plan.back, plan.backFare)
      : null;
  const ready = plan && outward && (plan.type !== "return" || inward);

  if (!plan || (data && !ready)) {
    return (
      <Page title={t(locale, "checkout.heading")} lead={t(locale, "checkout.nothing")}>
        <Link to="/" className={buttonVariants({ variant: "primary" })}>
          {t(locale, "missing.cta")}
        </Link>
      </Page>
    );
  }

  const buy = async (signer: SignerKind) => {
    if (!outward) return;
    setRefusal(null);
    setBuying(true);
    try {
      await buyTickets({ search: plan, outward, inward, passengerName: name.trim(), seats, signer }, saveTicket);
      await navigate({ to: "/tickets" });
    } catch (reason) {
      setRefusal(reason);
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
                {hasVaultPasskey && (
                  <>
                    <Button variant="primary" size="lg" disabled={buying} onClick={() => buy("vault")}>
                      <KeyRound aria-hidden="true" />
                      {t(locale, "checkout.vault")}
                    </Button>
                    <p className="text-ui text-ink-2">{t(locale, "checkout.vaultNote")}</p>
                  </>
                )}
                <Button variant={hasVaultPasskey ? "secondary" : "primary"} size="lg" disabled={buying} onClick={() => buy("test")}>
                  <Ticket aria-hidden="true" />
                  {t(locale, "checkout.test")}
                </Button>
                <p className="text-ui text-ink-2">{t(locale, "checkout.testNote")}</p>
                <Button size="lg" disabled={buying} onClick={() => buy("passkey")}>
                  <Fingerprint aria-hidden="true" />
                  {t(locale, "checkout.passkey")}
                </Button>
                <p className="text-ui text-ink-2">{t(locale, "checkout.passkeyNote")}</p>
              </JourneySummary>
            </div>
          </Card>
        </div>
      )}
    </Page>
  );
}
