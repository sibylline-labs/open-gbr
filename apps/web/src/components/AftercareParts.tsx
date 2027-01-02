/** What the refund and change panels have in common. */
import { formatGbp, type Pence } from "@open-gbr/rail-core";
import { ApiError } from "../lib/api.ts";
import { claimRoute } from "../lib/booking.ts";
import { t, type Locale } from "../lib/i18n.ts";
import type { StoredTrip, WalletTicket } from "../lib/pwa-wallet.ts";
import { type TicketLeg, useTicketBoard } from "./use-ticket-board.ts";
import { useAction } from "./use-action.ts";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/sibylline-cn";

export interface AftercareProps {
  readonly locale: Locale;
  readonly ticket: WalletTicket & { readonly trip: StoredTrip };
  /** Marks the ticket as void in the wallet. */
  readonly end: (ended: NonNullable<WalletTicket["ended"]>) => Promise<void>;
  /** Nothing about this ticket may be confirmed while a change to it is unanswered. */
  readonly held?: boolean;
}

/** `useAction`, for work on a ticket that may turn out to be void already: then the wallet says so, and not an error. */
export function useAftercare(end: AftercareProps["end"]) {
  const action = useAction();
  return {
    ...action,
    run: (work: () => Promise<void>) =>
      action.run(async () => {
        try {
          await work();
        } catch (reason) {
          if (!(reason instanceof ApiError && reason.code === "ticket_void")) throw reason;
          await end({ how: "ended" });
        }
      }),
  };
}

/** As late as the gateway asks a train to be before it counts. The gateway decides; this only picks what to offer. */
const DISRUPTED_MINUTES = 15;
const BY_CHOICE = "choice";

/** Lets a passenger say that their train let them down, when the board has one that did. Shows nothing when it has none. */
export function DisruptedTrain({ locale, ticket: { trip }, leg, serviceId, onChange }: Omit<AftercareProps, "end"> & {
  readonly leg: TicketLeg;
  readonly serviceId: string | undefined;
  readonly onChange: (serviceId: string | undefined) => void;
}) {
  const route = claimRoute(trip, leg);
  const { data } = useTicketBoard(trip, leg, {
    from: route.boardAt ?? route.from,
    to: route.alightAt ?? route.to,
  });
  const trains = (data?.rows ?? []).filter(
    ({ status, delayMinutes }) => status === "cancelled" || (delayMinutes ?? 0) >= DISRUPTED_MINUTES,
  );
  if (trains.length === 0) return null;
  return (
    <Field
      label={t(locale, "aftercare.reason")}
      description={t(locale, data?.source === "fixture" ? "aftercare.reasonSample" : "aftercare.reasonNote")}
      className="max-w-copy"
    >
      <Select
        value={serviceId ?? BY_CHOICE}
        onValueChange={(value) => onChange(value === BY_CHOICE ? undefined : value)}
        options={[
          { value: BY_CHOICE, label: t(locale, "aftercare.byChoice") },
          ...trains.map(({ serviceId: value, scheduledTime: time, status, delayMinutes }) => ({
            value,
            label:
              status === "cancelled"
                ? t(locale, "aftercare.cancelled", { time })
                : t(locale, "aftercare.late", { time, minutes: delayMinutes ?? 0 }),
          })),
        ]}
      />
    </Field>
  );
}

/** A quote, line by line. The last line is what the passenger signs for. */
export const QuoteLines = ({
  lines,
  className,
}: {
  readonly lines: readonly (readonly [label: string, amount: Pence, minus?: "minus"])[];
  readonly className?: string;
}) => (
  <dl className={cn("grid max-w-copy divide-y divide-hairline border-y border-hairline", className)}>
    {lines.map(([label, amount, minus], at) => (
      <div
        key={label}
        className={`flex justify-between gap-4 py-2 ${at === lines.length - 1 ? "font-semibold text-ink" : "text-ink-2"}`}
      >
        <dt>{label}</dt>
        <dd className="font-mono tabular-nums text-ink">
          {minus && amount > 0 && "\u2212"}
          {formatGbp(amount)}
        </dd>
      </div>
    ))}
  </dl>
);
