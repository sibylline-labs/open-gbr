import { parsePounds } from "../lib/departures.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";

export interface PaidFare {
  /** Pounds, as typed. */
  readonly text: string;
  /** `return` means `text` is half of what a return cost. */
  readonly ticket: "single" | "return";
}

export const DEFAULT_FARE: PaidFare = { text: "50.00", ticket: "single" };

export interface FareFieldsProps {
  readonly locale: Locale;
  readonly fare: PaidFare;
  readonly onChange: (fare: PaidFare) => void;
}

/** What the passenger paid for one leg, which is what a Delay Repay refund is worked out from. */
export const FareFields = ({ locale, fare, onChange }: FareFieldsProps) => (
  <>
    <Field label={t(locale, "live.fare")} error={parsePounds(fare.text) === null ? t(locale, "live.fareInvalid") : undefined}>
      <Input inputMode="decimal" value={fare.text} onChange={(e) => onChange({ ...fare, text: e.currentTarget.value })} />
    </Field>
    <Field label={t(locale, "live.ticketType")}>
      <SegmentedControl
        value={fare.ticket}
        onValueChange={(ticket) => onChange({ ...fare, ticket })}
        options={[
          { value: "single", label: t(locale, "search.single") },
          { value: "return", label: t(locale, "live.halfReturn") },
        ]}
      />
    </Field>
  </>
);
