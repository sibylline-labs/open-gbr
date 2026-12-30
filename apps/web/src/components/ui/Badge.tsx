import { cva, type VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils.ts";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-xs border bg-sunken px-2 py-0.5 font-mono text-micro tabular-nums",
  {
    variants: {
      tone: {
        neutral: "border-hairline-strong text-ink-2",
        ok: "border-ok/40 text-ok",
        accent: "border-gold/40 text-gold",
        warn: "border-warn/40 text-warn",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export interface BadgeProps extends VariantProps<typeof badgeVariants> {
  readonly icon?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}

export function Badge({ tone, icon, className, children }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)}>
      {icon}
      <span>{children}</span>
    </span>
  );
}
