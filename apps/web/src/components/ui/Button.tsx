import { Button as UiButton } from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../../lib/utils.ts";

export const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-sm border font-sans font-semibold transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-60",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-btn text-btn-ink shadow-btn hover:bg-btn-hover hover:text-btn-ink-hover",
        secondary: "border-btn-line bg-btn-2 text-ink shadow-btn-2 hover:border-ink-3 hover:bg-ink/8",
        danger:
          "border-danger/40 bg-danger/8 text-danger hover:bg-danger/15 aria-pressed:border-danger",
      },
      size: {
        sm: "min-h-10 px-3 py-1.5 text-micro",
        md: "min-h-11 px-4 py-2 text-ui",
        icon: "size-11 shrink-0 p-0",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type ButtonProps = Omit<ComponentProps<typeof UiButton>, "className"> &
  VariantProps<typeof buttonVariants> & { readonly className?: string };

export function Button({ variant, size, className, ...props }: ButtonProps) {
  return <UiButton className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
