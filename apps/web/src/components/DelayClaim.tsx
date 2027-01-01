import { useState } from "react";
import { formatGbp } from "@open-gbr/rail-core";
import { claimDelayRepay, type ClaimReceipt } from "../lib/booking.ts";
import type { DepartureBoardRow } from "../lib/corridors.ts";
import { useBoard } from "../lib/departures.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { useDelayRepayPreference } from "../lib/use-saved.ts";
import { useVaultSigner } from "../lib/use-vault-signer.ts";
import type { StoredTrip, WalletTicket } from "../lib/pwa-wallet.ts";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Status } from "@/components/ui/status";

const MOST_TRAINS = 4;

interface LegClaimProps {
  readonly locale: Locale;
  readonly ticket: WalletTicket & { readonly trip: StoredTrip };
  readonly leg: "outward" | "return";
}

/** What came of a claim, in words. */
export const claimOutcome = (receipt: ClaimReceipt, locale: Locale): string =>
  receipt.duplicate
    ? t(locale, "claim.duplicate", { amount: receipt.refundDisplay })
    : receipt.eligible
      ? t(locale, "claim.paid", { amount: receipt.refundDisplay, total: receipt.cumulativePaidDisplay })
      : t(locale, "claim.nothingMore", { total: receipt.cumulativePaidDisplay });

function LegClaim({ locale, ticket, leg }: LegClaimProps) {
  const { trip } = ticket;
  const { signedIn } = useApp();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const scheme = useDelayRepayPreference().data?.scheme ?? "dr15";
  const isReturn = trip.couponType === "return";
  const [from, to] = leg === "outward" ? [trip.from, trip.to] : [trip.to, trip.from];
  // Half of a return, rounded up as the ledger rounds it.
  const farePence = isReturn ? Math.floor((trip.farePence + 1) / 2) : trip.farePence;
  const { data, error, isPending } = useBoard({
    station: from,
    to,
    farePence,
    ticket: isReturn ? "return" : "single",
    scheme,
  });
  const [outcome, setOutcome] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<unknown>(null);

  const late = (data?.rows ?? []).filter((row) => row.delayRepay?.eligible).slice(0, MOST_TRAINS);
  const claim = async (row: DepartureBoardRow) => {
    setRefusal(null);
    setOutcome(null);
    try {
      setOutcome(claimOutcome(await claimDelayRepay(ticket, leg, row.serviceId, hasVaultPasskey ? "vault" : trip.signer), locale));
    } catch (reason) {
      setRefusal(reason);
    }
  };

  return (
    <div className="grid gap-3">
      {isReturn && <h3 className="text-row font-semibold text-ink">{t(locale, leg === "outward" ? "results.outward" : "results.inward")}</h3>}
      {isPending && <Status tone="busy">{t(locale, "live.loading")}</Status>}
      {error && <Problem locale={locale} error={error} />}
      {data?.source === "fixture" && <p className="text-ui text-ink-2">{t(locale, "claim.sample")}</p>}
      {data?.source === "published-timetable" && <p className="text-ui text-ink-2">{t(locale, "claim.published")}</p>}
      {data && late.length === 0 && <p>{t(locale, "claim.noDelays")}</p>}
      {late.length > 0 && (
        <ul className="grid list-none divide-y divide-hairline border-t border-hairline p-0">
          {late.map((row) => (
            <li key={row.serviceId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <span className="text-ink">
                <span className="font-mono tabular-nums">{row.scheduledTime}</span>{" "}
                {t(locale, "darwin.late", { minutes: row.delayMinutes ?? 0 })}
              </span>
              <Button size="sm" onClick={() => claim(row)}>
                {t(locale, "claim.button", { amount: formatGbp(row.delayRepay!.refundPence), time: row.scheduledTime })}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {outcome && (
        <Status live tone="good">
          {outcome}
        </Status>
      )}
      {refusal !== null && <Problem locale={locale} error={refusal} />}
    </div>
  );
}

/** Lets the passenger say which late train they were on, and claims for it in one press. */
export function DelayClaim({ locale, ticket }: Omit<LegClaimProps, "leg">) {
  return (
    <Disclosure summary={t(locale, "claim.heading")}>
      <div className="grid gap-6">
        <p className="max-w-copy">{t(locale, "claim.lead")}</p>
        <LegClaim locale={locale} ticket={ticket} leg="outward" />
        {ticket.trip.couponType === "return" && <LegClaim locale={locale} ticket={ticket} leg="return" />}
      </div>
    </Disclosure>
  );
}
