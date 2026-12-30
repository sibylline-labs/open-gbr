import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input as UiInput } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.ts";
import { CONTROL_CLASS, FIELD_CLASS, LABEL_CLASS } from "./field-styles.ts";

export type InputProps = Omit<ComponentProps<typeof UiInput>, "className"> & {
  readonly label: string;
  readonly className?: string;
};

export function Input({ label, className, ...props }: InputProps) {
  return (
    <Field className={FIELD_CLASS}>
      <FieldLabel className={LABEL_CLASS}>{label}</FieldLabel>
      <UiInput className={cn(CONTROL_CLASS, "font-mono tabular-nums", className)} {...props} />
    </Field>
  );
}
