import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/*
 * tailwind-merge only knows Tailwind's default names. Unregistered, `text-ui` reads as a colour
 * and would drop the real text colour beside it.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["display", "h2", "h3", "lead", "body", "ui", "code", "micro"],
      font: ["display"],
      shadow: ["panel", "btn", "btn-2"],
      container: ["wide", "copy"],
    },
  },
});

/** Joins class names; a later Tailwind utility replaces an earlier one of the same kind. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
