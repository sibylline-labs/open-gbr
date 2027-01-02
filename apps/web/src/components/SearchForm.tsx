import { shareAStation } from "@open-gbr/rail-core";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpDown, Search } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { RAILCARDS, type RailcardSelection } from "../lib/corridors.ts";
import { t } from "../lib/i18n.ts";
import {
  addDays,
  DEFAULT_TIME,
  MAX_PASSENGERS,
  type JourneySearch,
  type LondonNow,
  type TripType,
} from "../lib/journey-search.ts";
import { useSavedRailcards } from "../lib/use-saved.ts";
import { useApp } from "./AppState.tsx";
import { StationField } from "./StationField.tsx";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";

const numbers = (from: number) =>
  Array.from({ length: MAX_PASSENGERS + 1 - from }, (_, i) => ({ value: String(i + from), label: String(i + from) }));

const ADULTS = numbers(1);
const CHILDREN = numbers(0);

export interface SearchFormProps {
  readonly now: LondonNow;
  /** The search to start from, when there is one to change. */
  readonly initial?: JourneySearch;
}

/** Where, when and who. Submitting it puts the whole search in the address of the results page. */
export function SearchForm({ now, initial = {} }: SearchFormProps) {
  const { locale } = useApp();
  const navigate = useNavigate();
  const [type, setType] = useState<TripType>(initial.type ?? "single");
  const [from, setFrom] = useState<string | null>(initial.from ?? null);
  const [to, setTo] = useState<string | null>(initial.to ?? null);
  const [date, setDate] = useState(initial.date ?? now.date);
  const [time, setTime] = useState(initial.time ?? now.time);
  const [returnDate, setReturnDate] = useState(initial.returnDate ?? addDays(initial.date ?? now.date, 1));
  const [returnTime, setReturnTime] = useState(initial.returnTime ?? DEFAULT_TIME);
  const [adults, setAdults] = useState(String(initial.adults ?? 1));
  const [children, setChildren] = useState(String(initial.children ?? 0));
  const [railcard, setRailcard] = useState<RailcardSelection>(initial.railcard ?? "none");
  const [chosen, setChosen] = useState(initial.railcard !== undefined);
  const saved = useSavedRailcards().fallback;
  // The passenger's own Railcard fills in once it arrives, unless they have already picked or the address names one.
  useEffect(() => {
    if (!chosen && saved) setRailcard(saved);
  }, [chosen, saved]);
  const [checked, setChecked] = useState(false);

  const missing = t(locale, "search.stationNeeded");
  const errors = {
    from: from ? undefined : missing,
    to: !to ? missing : from && shareAStation(from, to) ? t(locale, "search.sameStation") : undefined,
    returnDate: type === "return" && returnDate < date ? t(locale, "search.returnTooEarly") : undefined,
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!from || !to || errors.from || errors.to || errors.returnDate || !date || !time) return;
    void navigate({
      to: "/results",
      search: {
        from,
        to,
        date,
        time,
        ...(type === "return" ? { returnDate, returnTime } : {}),
        adults: Number(adults),
        children: Number(children),
        // With a saved default, `none` has to be said, or the results would bring the default back.
        ...(railcard === "none" ? (saved ? { railcard } : {}) : { railcard }),
        type,
      },
    });
  };

  return (
    <form noValidate onSubmit={submit} aria-label={t(locale, "search.heading")} className="grid gap-4 sm:gap-5">
      <SegmentedControl
        aria-label={t(locale, "search.tripType")}
        value={type}
        onValueChange={setType}
        options={[
          { value: "single", label: t(locale, "search.single") },
          { value: "return", label: t(locale, "search.return") },
          { value: "open_return", label: t(locale, "search.openReturn") },
        ]}
      />

      {/* On a phone, Swap shares the row of the second label, so the two fields sit together at full width. */}
      <div className="grid grid-cols-1 items-start gap-4 sm:gap-3 sm:grid-cols-[1fr_auto_1fr]">
        <StationField
          cities
          locale={locale}
          label={t(locale, "search.fromLabel")}
          value={from}
          onChange={setFrom}
          error={checked ? errors.from : undefined}
        />
        <Button
          type="button"
          size="icon"
          aria-label={t(locale, "search.swap")}
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
          className="z-10 max-sm:col-start-1 max-sm:row-start-2 max-sm:-mt-3 max-sm:size-9 max-sm:justify-self-end sm:mt-6.5"
        >
          <ArrowUpDown aria-hidden="true" className="sm:rotate-90" />
        </Button>
        <StationField
          cities
          locale={locale}
          label={t(locale, "search.toLabel")}
          value={to}
          onChange={setTo}
          className="max-sm:col-start-1 max-sm:row-start-2"
          error={checked ? errors.to : undefined}
        />
      </div>

      <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-4">
        <Field label={t(locale, "search.outDate")}>
          <Input type="date" required min={now.date} value={date} onChange={(e) => setDate(e.currentTarget.value)} />
        </Field>
        <Field label={t(locale, "search.outTime")}>
          <Input type="time" required value={time} onChange={(e) => setTime(e.currentTarget.value)} />
        </Field>
        {type === "return" && (
          <>
            <Field label={t(locale, "search.returnDate")} error={checked ? errors.returnDate : undefined}>
              <Input
                type="date"
                required
                min={date}
                value={returnDate}
                onChange={(e) => setReturnDate(e.currentTarget.value)}
              />
            </Field>
            <Field label={t(locale, "search.returnTime")}>
              <Input type="time" required value={returnTime} onChange={(e) => setReturnTime(e.currentTarget.value)} />
            </Field>
          </>
        )}
      </div>
      {type === "open_return" && <p className="text-row text-ink-2">{t(locale, "search.openReturnNote")}</p>}

      <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-4">
        <Field label={t(locale, "search.adults")}>
          <Select options={ADULTS} value={adults} onValueChange={setAdults} />
        </Field>
        <Field label={t(locale, "search.children")}>
          <Select options={CHILDREN} value={children} onValueChange={setChildren} />
        </Field>
        <Field label={t(locale, "search.railcardLabel")} className="col-span-2">
          <Select
            options={RAILCARDS.map(({ id, labelEn, labelCy }) => ({
              value: id,
              label: locale === "cy-GB" ? labelCy : labelEn,
            }))}
            value={railcard}
            onValueChange={(next) => {
              setChosen(true);
              setRailcard(next);
            }}
          />
        </Field>
      </div>

      <Button type="submit" variant="primary" size="lg" className="w-full sm:w-auto sm:justify-self-start">
        <Search aria-hidden="true" />
        {t(locale, "search.submit")}
      </Button>
    </form>
  );
}
