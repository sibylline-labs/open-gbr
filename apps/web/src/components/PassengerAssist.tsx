import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { ASSIST_NOTE_MAX, type AssistRequest, UNKNOWN_OPERATOR } from "../../../tis/src/contract.ts";
import { amendAssist, assistQuery, cancelAssist, hasLeft, outwardTrains, requestAssist, returnTrains } from "../lib/assist.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { operatorName } from "../lib/operators.ts";
import type { StoredTrip, WalletTicket } from "../lib/pwa-wallet.ts";
import { useAssistProfile } from "../lib/use-saved.ts";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Disclosure } from "@/components/ui/disclosure";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";

interface AssistProps {
  readonly locale: Locale;
  readonly ticket: WalletTicket & { readonly trip: StoredTrip };
}
interface LegProps extends AssistProps {
  readonly leg: AssistRequest["leg"];
  /** The newest request for the leg, whatever became of it. */
  readonly request: AssistRequest | undefined;
}
type Draft = Pick<AssistRequest, "needs" | "notes">;

const EMPTY: Draft = { needs: { wheelchair: false, rampNeeded: false, visualAid: false, hearingAid: false }, notes: "" };
const NEEDS = [
  ["wheelchair", "saved.assist.wheelchair"],
  ["rampNeeded", "saved.assist.ramp"],
  ["visualAid", "saved.assist.visual"],
  ["hearingAid", "saved.assist.hearing"],
] as const;
const TONES = { submitted: "busy", amended: "busy", confirmed: "good", pending_timeout: "bad", cancelled: "quiet" } as const;

const answerTime = (at: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, { timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(at));

const legName = (locale: Locale, leg: AssistRequest["leg"]) => t(locale, leg === "outward" ? "results.outward" : "results.inward");

/** Where a request stands. It is outside the part that folds away, so that an unanswered one is always in sight. */
function LegStatus({ locale, ticket, leg, request }: LegProps) {
  const heading = useId();
  return (
    <div className="grid gap-3 empty:hidden">
      {request && (
        <>
          <Status live tone={TONES[request.status]}>
            {ticket.trip.couponType === "return" && `${legName(locale, leg)}: `}
            {t(locale, `assist.${request.status}`, { time: answerTime(request.answerBy, locale) })}
          </Status>
          {request.trains.length > 1 && request.status !== "confirmed" && request.status !== "cancelled" && (
            <ul className="grid list-none gap-1 p-0 text-row text-ink-2">
              {request.trains.map(({ from, operator, departs, acknowledged }) => (
                <li key={`${from}${departs}`}>
                  <span className="font-mono tabular-nums">{departs}</span>{" "}
                  {t(locale, acknowledged ? "assist.trainAnswered" : "assist.trainWaiting", {
                    operator: operator === UNKNOWN_OPERATOR ? t(locale, "assist.unknownOperator") : operatorName(operator),
                  })}
                </li>
              ))}
            </ul>
          )}
          {request.status === "pending_timeout" && (
            <section aria-labelledby={heading} className="grid gap-2 rounded-sm border border-warn bg-panel p-4 text-row text-ink">
              <h3 id={heading} className="font-semibold">
                {t(locale, "assist.turnUpHeading")}
              </h3>
              <p className="max-w-copy">{t(locale, "assist.turnUp")}</p>
              <p className="max-w-copy text-ink-2">{t(locale, "assist.turnUpOpen")}</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function LegForm({ locale, ticket, leg, request }: LegProps) {
  const queryClient = useQueryClient();
  const { trip } = ticket;
  const action = useAction();
  const { data: profile } = useAssistProfile();
  const [edited, setEdited] = useState<Draft | null>(null);
  const [when, setWhen] = useState<{ readonly date: string; readonly departs: string } | null>(null);
  const [checked, setChecked] = useState(false);

  const live = request !== undefined && request.status !== "cancelled" ? request : null;
  // What has been asked for fills the form, or else what the passenger saved, until they type over it.
  const draft = edited ?? live ?? profile ?? null;
  const notes = draft?.notes ?? "";
  const needs = draft === null ? EMPTY.needs : "needs" in draft ? draft.needs : draft;
  const back = when ?? (live ? { date: live.date, departs: live.trains[0]!.departs } : { date: "", departs: "" });

  const edit = (change: Partial<Draft>) => setEdited({ needs: pickNeeds(needs), notes, ...change });
  const nothing = !NEEDS.some(([need]) => needs[need]) && notes.trim() === "";
  const tooLong = notes.length > ASSIST_NOTE_MAX;
  const noTrain = leg === "return" && (back.date === "" || back.departs === "");

  const keep = async (sent: Promise<AssistRequest>) => {
    const made = await sent;
    const { queryKey } = assistQuery(ticket);
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, (held) => [made, ...(held ?? []).filter(({ requestId }) => requestId !== made.requestId)]);
    setEdited(null);
    setWhen(null);
    setChecked(false);
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (nothing || tooLong || noTrain) return;
    const ask = {
      date: leg === "outward" ? trip.date : back.date,
      trains: leg === "outward" ? outwardTrains(trip) : returnTrains(trip, back.departs),
      needs: pickNeeds(needs),
      notes,
    };
    void action.run(() => keep(live ? amendAssist(ticket, live.requestId, ask) : requestAssist(ticket, { leg, ...ask })));
  };
  const cancel = live && (
    <Button disabled={action.busy} onClick={() => void action.run(() => keep(cancelAssist(ticket, live.requestId)))}>
      {t(locale, "assist.cancel")}
    </Button>
  );
  const refusal = action.refusal !== null && <Problem locale={locale} error={action.refusal} />;

  const left = leg === "outward" && hasLeft(trip);
  if (left || live?.status === "pending_timeout") {
    return (
      <div className="grid justify-items-start gap-3">
        {left && <p>{t(locale, "assist.departed")}</p>}
        {refusal}
        {cancel}
      </div>
    );
  }
  return (
    <form noValidate onSubmit={send} className="grid justify-items-start gap-3">
      {live === null && edited === null && profile && <p>{t(locale, "assist.prefilled")}</p>}
      {leg === "return" && (
        <div className="grid w-full gap-3 sm:grid-cols-2">
          <Field label={t(locale, "assist.returnDate")}>
            <Input type="date" min={trip.date} value={back.date} onChange={(e) => setWhen({ ...back, date: e.currentTarget.value })} />
          </Field>
          <Field label={t(locale, "assist.returnTime")}>
            <Input type="time" value={back.departs} onChange={(e) => setWhen({ ...back, departs: e.currentTarget.value })} />
          </Field>
        </div>
      )}
      <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
        <legend className="sr-only">{t(locale, "assist.heading")}</legend>
        {NEEDS.map(([need, label]) => (
          <Checkbox
            key={need}
            label={t(locale, label)}
            checked={needs[need]}
            onCheckedChange={(next) => edit({ needs: { ...pickNeeds(needs), [need]: next === true } })}
          />
        ))}
      </fieldset>
      <Field
        label={t(locale, "saved.assist.notes")}
        description={t(locale, "assist.notesNote", { max: ASSIST_NOTE_MAX })}
        error={tooLong ? t(locale, "assist.notesTooLong", { count: notes.length, max: ASSIST_NOTE_MAX }) : undefined}
        className="w-full"
      >
        <Textarea value={notes} onChange={(e) => edit({ notes: e.currentTarget.value.replace(/\p{Cc}/gu, " ") })} />
      </Field>
      {checked && nothing && <Status tone="bad">{t(locale, "assist.nothing")}</Status>}
      {checked && noTrain && <Status tone="bad">{t(locale, "assist.returnNeeded")}</Status>}
      <p className="max-w-copy">{t(locale, "assist.share")}</p>
      {refusal}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={action.busy}>
          {t(locale, live ? "assist.change" : "assist.send")}
        </Button>
        {cancel}
      </div>
    </form>
  );
}

/** The four needs alone, from a saved profile that holds its notes beside them. */
const pickNeeds = ({ wheelchair, rampNeeded, visualAid, hearingAid }: Draft["needs"]): Draft["needs"] => ({
  wheelchair,
  rampNeeded,
  visualAid,
  hearingAid,
});

/** Asks the train companies for help at the station, and says where that stands. */
export function PassengerAssist({ locale, ticket }: AssistProps) {
  const { isOffline } = useApp();
  const { data, error } = useQuery(assistQuery(ticket));
  const legs = ticket.trip.couponType === "return" ? (["outward", "return"] as const) : (["outward"] as const);
  const newest = (leg: AssistRequest["leg"]) => data?.find((request) => request.leg === leg);
  return (
    <div className="grid gap-4">
      <Disclosure summary={t(locale, "assist.heading")}>
        <div className="grid gap-6">
          <p className="max-w-copy">{t(locale, "assist.lead")}</p>
          {isOffline && <p>{t(locale, "assist.offline")}</p>}
          {error && <Problem locale={locale} error={error} />}
          {data &&
            legs.map((leg) => (
              <div key={leg} className="grid gap-3">
                {legs.length > 1 && <h3 className="text-row font-semibold text-ink">{legName(locale, leg)}</h3>}
                <LegForm locale={locale} ticket={ticket} leg={leg} request={newest(leg)} />
              </div>
            ))}
        </div>
      </Disclosure>
      {legs.map((leg) => (
        <LegStatus key={leg} locale={locale} ticket={ticket} leg={leg} request={newest(leg)} />
      ))}
    </div>
  );
}
