import { CORRIDOR_PRESETS, stationLabel } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { StationCombobox, type StationOption } from "./ui/StationCombobox.tsx";

export interface CorridorPickerProps {
  readonly locale: Locale;
  readonly corridorId: string;
  readonly onChange: (corridorId: string) => void;
}

/** From and To station fields, limited to the pairs in the seed corridor pack. */
export function CorridorPicker({ locale, corridorId, onChange }: CorridorPickerProps) {
  const current = CORRIDOR_PRESETS.find((c) => c.id === corridorId) ?? CORRIDOR_PRESETS[0]!;
  const option = (crs: string): StationOption => ({ crs, name: stationLabel(crs, locale) });
  const origins = [...new Set(CORRIDOR_PRESETS.map((c) => c.origin.crs))].map(option);
  const reachable = CORRIDOR_PRESETS.filter((c) => c.origin.crs === current.origin.crs);

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <StationCombobox
        label={t(locale, "search.fromLabel")}
        value={current.origin.crs}
        stations={origins}
        emptyLabel={t(locale, "search.noStation")}
        onChange={(crs) => {
          const next = CORRIDOR_PRESETS.find((c) => c.origin.crs === crs);
          if (next) onChange(next.id);
        }}
      />
      <StationCombobox
        label={t(locale, "search.toLabel")}
        value={current.destination.crs}
        stations={reachable.map((c) => option(c.destination.crs))}
        emptyLabel={t(locale, "search.noStation")}
        onChange={(crs) => {
          const next = reachable.find((c) => c.destination.crs === crs);
          if (next) onChange(next.id);
        }}
      />
    </div>
  );
}
