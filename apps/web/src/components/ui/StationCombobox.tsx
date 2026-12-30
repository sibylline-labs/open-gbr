import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@ui-sdk/react/combobox";
import { ChevronsUpDown } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import {
  CONTROL_CLASS,
  FIELD_CLASS,
  LABEL_CLASS,
  OPTION_CLASS,
  POPUP_CLASS,
} from "./field-styles.ts";

export interface StationOption {
  readonly crs: string;
  readonly name: string;
}

export interface StationComboboxProps {
  readonly label: string;
  readonly value: string;
  readonly stations: readonly StationOption[];
  readonly emptyLabel: string;
  readonly onChange: (crs: string) => void;
}

/** The label carries the CRS code, so typing either the name or the code finds a station. */
function stationText(station: StationOption): string {
  return `${station.name} (${station.crs})`;
}

export function StationCombobox({
  label,
  value,
  stations,
  emptyLabel,
  onChange,
}: StationComboboxProps) {
  return (
    <div className={FIELD_CLASS}>
      <Combobox
        value={value}
        onValueChange={(crs) => {
          if (crs !== null && crs !== value) onChange(crs);
        }}
        itemToLabel={(crs) => {
          const station = stations.find((s) => s.crs === crs);
          return station ? stationText(station) : crs;
        }}
      >
        <ComboboxLabel className={LABEL_CLASS}>{label}</ComboboxLabel>
        <div className="relative">
          <ComboboxInput
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
            className={cn(CONTROL_CLASS, "truncate pr-9")}
          />
          <ChevronsUpDown
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-ink-3"
          />
        </div>
        <ComboboxContent sideOffset={4} className={POPUP_CLASS}>
          <ComboboxEmpty className="px-3 text-ui text-ink-2 not-empty:py-3">{emptyLabel}</ComboboxEmpty>
          <ComboboxList>
            {stations.map((station) => (
              <ComboboxItem
                key={station.crs}
                value={station.crs}
                label={stationText(station)}
                className={OPTION_CLASS}
              >
                <span>{station.name}</span>
                <span className="font-mono text-micro">{station.crs}</span>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
