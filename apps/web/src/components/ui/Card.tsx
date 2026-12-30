import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.ts";

const cardVariants = cva("min-w-0 rounded-lg border border-hairline-strong p-5 sm:p-6", {
  variants: {
    /** `night` and `band` swap the token register for boards, code panels and tickets. */
    tone: { panel: "bg-panel", night: "reg-night", band: "reg-band" },
    /** Corner registration dots, used on specimen plates. */
    reticles: { true: "specimen-reticles" },
  },
  defaultVariants: { tone: "panel" },
});

export interface CardProps extends ComponentProps<"div">, VariantProps<typeof cardVariants> {
  readonly as?: "div" | "article" | "aside" | "li";
}

export function Card({ as = "div", tone, reticles, className, ...props }: CardProps) {
  // The element kinds share every prop used here; one alias keeps the ref type single.
  const Tag = as as "div";
  return <Tag className={cn(cardVariants({ tone, reticles }), className)} {...props} />;
}
