import { t, type Locale } from "../lib/i18n.ts";
import { stationOptions } from "../lib/stations.ts";
import { Combobox } from "@/components/ui/combobox";
import { Field } from "@/components/ui/field";

export interface StationFieldProps {
  readonly locale: Locale;
  readonly label: string;
  readonly value: string | null;
  readonly onChange: (crs: string) => void;
  readonly error?: string | undefined;
}

/** Any Great Britain station, by name or by its three-letter code. */
export function StationField({ locale, label, value, onChange, error }: StationFieldProps) {
  return (
    <Field label={label} error={error}>
      <Combobox
        options={stationOptions(locale)}
        value={value}
        onValueChange={onChange}
        placeholder={t(locale, "search.placeholder")}
        emptyLabel={t(locale, "search.noStation")}
        toggleLabel={t(locale, "search.showStations")}
        moreLabel={(shown, found) => t(locale, "search.moreStations", { shown, found })}
      />
    </Field>
  );
}
