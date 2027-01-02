import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/sibylline-cn";

/** Tracks whether a vertically scrollable element has more content hidden below its bottom edge. */
export function useHasMoreBelow() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const measure = useCallback((): void => {
    if (!element) {
      setHasMore(false);
      return;
    }
    const next = element.scrollHeight - element.scrollTop - element.clientHeight > 4;
    setHasMore((current) => (current === next ? current : next));
  }, [element]);

  useEffect(() => {
    if (!element) return undefined;
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const mutation = new MutationObserver(measure);
    mutation.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [element, measure]);

  return { ref: setElement, hasMore, measure };
}

/** Subtle fade at the bottom of a scrollable region so a clipped mid-row reads as more content below. */
export const ScrollFade = ({ className }: { readonly className?: string }) => (
  <div
    aria-hidden="true"
    data-scroll-fade=""
    className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-t from-ground/85 to-transparent", className)}
  />
);
