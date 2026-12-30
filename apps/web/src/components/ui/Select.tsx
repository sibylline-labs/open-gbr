import {
  Select as UiSelect,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectList,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import {
  CONTROL_CLASS,
  FIELD_CLASS,
  LABEL_CLASS,
  OPTION_CLASS,
  POPUP_CLASS,
} from "./field-styles.ts";

export interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: string;
}

export interface SelectProps<V extends string> {
  readonly label: string;
  readonly value: V;
  readonly options: readonly SelectOption<V>[];
  readonly onChange: (next: V) => void;
}

export function Select<V extends string>({ label, value, options, onChange }: SelectProps<V>) {
  return (
    <div className={FIELD_CLASS}>
      <UiSelect
        items={options.map((option) => ({ value: option.value, label: option.label }))}
        value={value}
        onValueChange={(next) => {
          const chosen = options.find((option) => option.value === next);
          if (chosen) onChange(chosen.value);
        }}
      >
        <SelectLabel className={LABEL_CLASS}>{label}</SelectLabel>
        <SelectTrigger
          className={cn(CONTROL_CLASS, "flex cursor-pointer items-center justify-between gap-2")}
        >
          <span className="truncate">
            <SelectValue />
          </span>
          <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
        </SelectTrigger>
        <SelectContent sideOffset={4} className={POPUP_CLASS}>
          <SelectList>
            {options.map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                label={option.label}
                className={OPTION_CLASS}
              >
                {option.label}
                <SelectItemIndicator>
                  <Check aria-hidden="true" className="h-4 w-4" />
                </SelectItemIndicator>
              </SelectItem>
            ))}
          </SelectList>
        </SelectContent>
      </UiSelect>
    </div>
  );
}
