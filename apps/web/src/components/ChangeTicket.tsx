import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatGbp, pence } from "@open-gbr/rail-core";
import { sameSession } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { type ChangeQuote, changeTicket, quoteChange } from "../lib/aftercare.ts";
import { t } from "../lib/i18n.ts";
import { londonNow, type PlannableSearch, type TripType } from "../lib/journey-search.ts";
import { type FareChoice, fareChoices, type Selection, SPLIT_FARE, type Train, useJourneys } from "../lib/journeys.ts";
import { ticketSigner, useVaultSigner } from "../lib/use-vault-signer.ts";
import { type AftercareProps, DisruptedTrain, QuoteLines, useAftercare } from "./AftercareParts.tsx";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";

/** What one train sells as one ticket. A change swaps a ticket for a ticket, so split tickets are left out. */
const faresOf = (train: Train, type: TripType): readonly FareChoice[] => fareChoices(train, type).filter(({ id }) => id !== SPLIT_FARE);

/** Finds another train on the same route, shows what moving to it costs, and moves against one signature. */
export function ChangeTicket({ locale, ticket, end, held = false }: AftercareProps) {
  const { trip } = ticket;
  const { saveTicket, signedIn } = useApp();
  const queryClient = useQueryClient();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const type: TripType = trip.couponType === "return" ? "open_return" : "single";
  const [date, setDate] = useState(trip.date);
  const [time, setTime] = useState(trip.departure);
  const [search, setSearch] = useState<PlannableSearch | null>(null);
  const [picked, setPicked] = useState<{ readonly train?: string; readonly fare?: string }>({});
  const [serviceId, setServiceId] = useState<string>();
  const [quote, setQuote] = useState<ChangeQuote | null>(null);
  const { busy, refusal, run, clear } = useAftercare(end);
  // The refusal locks it too: a device with no room keeps no order to do so.
  const locked = held || (refusal instanceof ApiError && refusal.code === "order_reconciling");
  const { data, error, isFetching } = useJourneys(search);

  // A quote stands for one train and fare, so a new answer takes it away.
  const forget = () => {
    clear();
    setQuote(null);
  };
  const childOnly = trip.adults === 0 && trip.children > 0;
  const find = () => {
    forget();
    setPicked({});
    setSearch({
      from: trip.from,
      to: trip.to,
      date,
      time,
      type,
      adults: Math.max(1, trip.adults),
      children: trip.children,
      ...(trip.railcard === undefined ? {} : { railcard: trip.railcard }),
    });
  };
  const trains = (data?.data.journeys ?? []).filter((train) => faresOf(train, type).length > 0);
  const train = trains.find(({ departure }) => departure.time === picked.train) ?? trains[0];
  const fares = train ? faresOf(train, type) : [];
  // The kind of ticket they have now, until they say otherwise: the cheapest may be one that is never refunded.
  const fare =
    fares.find(({ id }) => id === picked.fare) ??
    fares.find(({ ticketCode, travelClass }) => ticketCode === trip.ticketCode && travelClass === trip.travelClass) ??
    fares[0];
  const chosen: Selection | null = train && fare ? { train, fare } : null;

  const sign = (agreed: ChangeQuote, selection: Selection) =>
    run(async () => {
      const signer = ticketSigner(hasVaultPasskey, trip.signer);
      await changeTicket(ticket, { date: search!.date, selection, serviceId }, agreed, signer, async (next) => {
        // The new one first: if anything stops here, the passenger has the ticket that is good.
        await saveTicket(next);
        await end({ how: "changed", replacedBy: next.utn });
      }, sameSession(queryClient));
    });

  return (
    <Disclosure summary={t(locale, "change.heading")} className="border-t-0">
      <div className="grid justify-items-start gap-5">
        <p className="max-w-copy">{t(locale, "change.lead")}</p>
        <DisruptedTrain
          locale={locale}
          ticket={ticket}
          leg="outward"
          serviceId={serviceId}
          onChange={(next) => {
            forget();
            setServiceId(next);
          }}
        />
        <form
          className="grid w-full max-w-copy justify-items-start gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            find();
          }}
        >
          <FieldRow className="w-full grid-cols-[3fr_2fr]">
            <Field label={t(locale, "change.date")}>
              <Input type="date" required min={londonNow().date} value={date} onChange={(e) => setDate(e.currentTarget.value)} />
            </Field>
            <Field label={t(locale, "change.time")}>
              <Input type="time" required value={time} onChange={(e) => setTime(e.currentTarget.value)} />
            </Field>
          </FieldRow>
          <Button size="sm" type="submit" disabled={busy}>
            {t(locale, "change.find")}
          </Button>
        </form>
        {isFetching && (
          <Status live tone="busy">
            {t(locale, "change.finding")}
          </Status>
        )}
        {error && <Problem locale={locale} error={error} />}
        {data && !isFetching && chosen === null && <p role="status">{t(locale, "change.noTrains")}</p>}
        {chosen !== null && !isFetching && (
          <div className="grid w-full max-w-copy justify-items-start gap-4">
            <Field label={t(locale, "change.train")} className="w-full">
              <Select
                value={chosen.train.departure.time}
                onValueChange={(next) => {
                  forget();
                  setPicked({ train: next });
                }}
                options={trains.map(({ departure, arrival }) => ({
                  value: departure.time,
                  label: `${departure.time} \u2013 ${arrival.time}`,
                }))}
              />
            </Field>
            <Field label={t(locale, "change.fare")} className="w-full">
              <Select
                value={chosen.fare.id}
                onValueChange={(next) => {
                  forget();
                  setPicked({ train: chosen.train.departure.time, fare: next });
                }}
                options={fares.map(({ id, band, travelClass, totalPence, childUnitPence }) => ({
                  value: id,
                  label: t(locale, "fare.named", {
                    band: t(locale, `fare.${band === "split" ? "advance" : band}`),
                    travelClass: t(locale, `fare.${travelClass}`),
                  }),
                  hint: formatGbp(
                    childOnly && childUnitPence !== undefined ? pence(childUnitPence * trip.children) : totalPence,
                  ),
                }))}
              />
            </Field>
            {quote === null ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => setQuote(await quoteChange(ticket, { date: search!.date, selection: chosen, serviceId })))
                }
              >
                {t(locale, "change.check")}
              </Button>
            ) : (
              <>
                <div className="w-full">
                  <QuoteLines
                    lines={[
                      [t(locale, "change.newFare"), quote.newFarePence],
                      [t(locale, "aftercare.paid"), quote.oldFarePence],
                      [t(locale, "change.difference"), quote.fareDifferencePence],
                      [t(locale, "aftercare.fee"), quote.adminFeePence],
                      [t(locale, "change.youPay"), quote.totalDuePence],
                    ]}
                  />
                </div>
                {quote.circumstance === "disruption" && <p>{t(locale, "aftercare.noFee")}</p>}
                {quote.newFarePence < quote.oldFarePence && <p>{t(locale, "change.cheaper")}</p>}
                <p>{t(locale, "change.warning")}</p>
                <Button variant="primary" disabled={busy || locked} onClick={() => void sign(quote, chosen)}>
                  {t(locale, "change.button", { amount: formatGbp(quote.totalDuePence) })}
                </Button>
              </>
            )}
          </div>
        )}
        {held && !busy && <p role="status">{t(locale, "aftercare.held")}</p>}
        {busy && (
          <Status live tone="busy">
            {t(locale, "aftercare.busy")}
          </Status>
        )}
        {refusal !== null && <Problem locale={locale} error={refusal} />}
      </div>
    </Disclosure>
  );
}
