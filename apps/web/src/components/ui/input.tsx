"use client";

import { Input as UiInput } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import { cn, type Styled } from "@/lib/sibylline-cn";
import { CONTROL } from "@/lib/sibylline-control";

export type InputProps = Styled<ComponentProps<typeof UiInput>>;

/** One line of text. Put it in a `Field`, or give it an `aria-label`. */
export const Input = ({ className, ...props }: InputProps) => <UiInput {...props} className={cn(CONTROL, "h-11", className)} />;
