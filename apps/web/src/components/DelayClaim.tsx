import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";
import { formatGbp } from "@open-gbr/rail-core";
import { sameSession } from "../lib/account.ts";
import { claimDelayRepay, claimRoute, type ClaimReceipt } from "../lib/booking.ts";
import type { DepartureBoardRow } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { ticketSigner, useVaultSigner } from "../lib/use-vault-signer.ts";
import type { StoredTrip, WalletTicket } from "../lib/pwa-wallet.ts";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { type TicketLeg, useTicketBoard } from "./use-ticket-board.ts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Status } from "@/components/ui/status";

const MOST_TRAINS = 4;

interface LegClaimProps {
  readonly locale: Locale;
  readonly ticket: WalletTicket & { readonly trip: StoredTrip };
  readonly leg: TicketLeg;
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
  const queryClient = useQueryClient();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const isReturn = trip.couponType === "return";
  const route = claimRoute(trip, leg);
  const { data, error, isPending } = useTicketBoard(trip, leg, {
    from: route.boardAt ?? route.from,
    to: route.alightAt ?? route.to,
  });
  const [outcome, setOutcome] = useState<string | null>(null);
  const [claimed, setClaimed] = useState<
    Readonly<Record<string, { readonly delayMinutes: number; readonly receipt: ClaimReceipt }>>
  >({});
  const [refusal, setRefusal] = useState<unknown>(null);

  const late = (data?.rows ?? []).filter((row) => row.delayRepay?.eligible).slice(0, MOST_TRAINS);
  const claim = async (row: DepartureBoardRow) => {
    setRefusal(null);
    setOutcome(null);
    try {
      const receipt = await claimDelayRepay(
        ticket,
        leg,
        row.serviceId,
        ticketSigner(hasVaultPasskey, trip.signer),
        sameSession(queryClient),
      );
      setClaimed((prev) => ({
        ...prev,
        [row.serviceId]: { delayMinutes: row.delayMinutes ?? 0, receipt },
      }));
      setOutcome(claimOutcome(receipt, locale));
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
          {late.map((row) => {
            const settled = claimed[row.serviceId];
            const isClaimed = settled !== undefined && settled.delayMinutes >= (row.delayMinutes ?? 0);
            return (
              <li
                key={row.serviceId}
                data-claimed={isClaimed ? "true" : undefined}
                className="flex flex-wrap items-center justify-between gap-3 py-2.5"
              >
                <span className="text-ink">
                  <span className="font-mono tabular-nums">{row.scheduledTime}</span>{" "}
                  {t(locale, "darwin.late", { minutes: row.delayMinutes ?? 0 })}
                </span>
                {isClaimed ? (
                  settled.receipt.eligible ? (
                    <Badge tone="ok">
                      <Check aria-hidden="true" />
                      {t(locale, "claim.paidBadge", { amount: settled.receipt.refundDisplay })}
                    </Badge>
                  ) : (
                    <Badge tone="neutral">{t(locale, "claim.nothingMoreBadge")}</Badge>
                  )
                ) : (
                  <Button size="sm" onClick={() => claim(row)}>
                    {t(locale, "claim.button", { amount: formatGbp(row.delayRepay!.refundPence), time: row.scheduledTime })}
                  </Button>
                )}
              </li>
            );
          })}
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
