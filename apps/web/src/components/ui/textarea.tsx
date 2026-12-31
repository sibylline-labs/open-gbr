"use client";

import { Textarea as UiTextarea } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import { cn, type Styled } from "@/lib/sibylline-cn";
import { CONTROL } from "@/lib/sibylline-control";

export type TextareaProps = Styled<ComponentProps<typeof UiTextarea>>;

/** Several lines of text. Put it in a `Field`, or give it an `aria-label`. */
export const Textarea = ({ className, ...props }: TextareaProps) => (
  <UiTextarea {...props} className={cn(CONTROL, "min-h-24 py-2", className)} />
);
