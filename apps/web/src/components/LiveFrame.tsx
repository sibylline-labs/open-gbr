import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/sibylline-cn";

export interface LiveFrameProps {
  /** The id of the train whose panel is open. */
  readonly chosen: string | null;
  readonly className?: string;
  readonly children: ReactNode;
}

/** The box a picture of the railway stands in. The map and the berth diagram share it, so that going from one to the other moves nothing else. */
export function LiveFrame({ chosen, className, children }: LiveFrameProps) {
  const frame = useRef<HTMLDivElement>(null);
  // On a phone the train's panel comes up over the lower half of the screen, so the picture moves to the upper half.
  useEffect(() => {
    if (chosen === null || matchMedia("(min-width: 64rem)").matches) return;
    frame.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [chosen]);
  return (
    <div
      ref={frame}
      data-live-frame=""
      className={cn(
        "reg-night relative h-[60dvh] max-lg:-scroll-mt-14 min-h-72 overflow-hidden rounded-lg border border-hairline-strong bg-sunken lg:h-[min(44rem,calc(100dvh-10rem))]",
        className,
      )}
    >
      {children}
    </div>
  );
}
