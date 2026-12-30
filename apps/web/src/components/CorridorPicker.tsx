import { CORRIDOR_PRESETS, stationLabel } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Combobox } from "@/components/ui/combobox";
import { Field } from "@/components/ui/field";

export interface CorridorPickerProps {
  readonly locale: Locale;
  readonly corridorId: string;
  readonly onChange: (corridorId: string) => void;
}

/** From and To station fields, limited to the pairs in the seed corridor pack. */
export function CorridorPicker({ locale, corridorId, onChange }: CorridorPickerProps) {
  const current = CORRIDOR_PRESETS.find((c) => c.id === corridorId) ?? CORRIDOR_PRESETS[0]!;
  const option = (crs: string) => ({ value: crs, label: stationLabel(crs, locale), hint: crs });
  const origins = [...new Set(CORRIDOR_PRESETS.map((c) => c.origin.crs))];
  const reachable = CORRIDOR_PRESETS.filter((c) => c.origin.crs === current.origin.crs);
  const choose = (next: (typeof CORRIDOR_PRESETS)[number] | undefined) => {
    if (next && next.id !== current.id) onChange(next.id);
  };

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label={t(locale, "search.fromLabel")}>
        <Combobox
          value={current.origin.crs}
          options={origins.map(option)}
          emptyLabel={t(locale, "search.noStation")}
          toggleLabel={t(locale, "search.showStations")}
          onValueChange={(crs) => {
            if (crs !== current.origin.crs) choose(CORRIDOR_PRESETS.find((c) => c.origin.crs === crs));
          }}
        />
      </Field>
      <Field label={t(locale, "search.toLabel")}>
        <Combobox
          value={current.destination.crs}
          options={reachable.map((c) => option(c.destination.crs))}
          emptyLabel={t(locale, "search.noStation")}
          toggleLabel={t(locale, "search.showStations")}
          onValueChange={(crs) => choose(reachable.find((c) => c.destination.crs === crs))}
        />
      </Field>
    </div>
  );
}
