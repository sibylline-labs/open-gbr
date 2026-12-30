/** Dragging, pinching and zooming on a scrolling region. The browser does the scrolling itself, for touch, trackpad and keys. */

export interface Point {
  readonly clientX: number;
  readonly clientY: number;
}

export interface GestureHandlers {
  /** Zooms by a factor and keeps what is under `at` where it is. */
  readonly onZoom: (factor: number, at: Point) => void;
  /** The visitor moved the picture. Scrolling the page over it is not that. */
  readonly onGrab: () => void;
  readonly signal: AbortSignal;
}

/** A wheel turns by about 100 and a pinch on a trackpad by a few at a time. */
const WHEEL_RATE = 0.01;
const MOST_PER_WHEEL = 0.25;
/** A region that scrolls this soon after a wheel, touch or key was moved by it. */
const HAND_MS = 150;

const between = (touches: TouchList): Point & { readonly apart: number } => {
  const [a, b] = [touches[0]!, touches[1]!];
  return {
    clientX: (a.clientX + b.clientX) / 2,
    clientY: (a.clientY + b.clientY) / 2,
    apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
};

/** Listens to the element itself, because React's own wheel and touch handlers may not stop the browser's zoom. */
export function listenForGestures(region: HTMLElement, { onZoom, onGrab, signal }: GestureHandlers): void {
  const firm = { signal, passive: false } as const;
  let touchedAt = -Infinity;
  const touch = (): void => void (touchedAt = performance.now());
  // Only the browser knows whether a wheel, a swipe or a key moves the region or the page behind it.
  region.addEventListener("scroll", () => performance.now() - touchedAt < HAND_MS && onGrab(), { signal, passive: true });
  region.addEventListener("keydown", touch, { signal });

  region.addEventListener(
    "wheel",
    (event) => {
      // A pinch on a trackpad arrives as a wheel with Ctrl held. A plain wheel scrolls.
      if (!event.ctrlKey && !event.metaKey) return touch();
      event.preventDefault();
      onZoom(Math.exp(Math.max(-MOST_PER_WHEEL, Math.min(MOST_PER_WHEEL, -event.deltaY * WHEEL_RATE))), event);
    },
    firm,
  );

  let apart = 0;
  region.addEventListener("touchstart", ({ touches }) => void (apart = touches.length === 2 ? between(touches).apart : 0), { signal, passive: true });
  region.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length !== 2 || apart === 0) return touch();
      event.preventDefault();
      const now = between(event.touches);
      onZoom(now.apart / apart, now);
      apart = now.apart;
    },
    firm,
  );

  region.addEventListener(
    "pointerdown",
    ({ pointerType, button, pointerId, target, clientX, clientY }) => {
      if (pointerType !== "mouse" || button !== 0 || (target as Element).closest("a, button")) return;
      const { left, top } = region.getBoundingClientRect();
      // The scrollbars are part of the region, and they drag the other way.
      if (clientX - left >= region.clientWidth || clientY - top >= region.clientHeight) return onGrab();
      region.setPointerCapture(pointerId);
      const drag = new AbortController();
      const held = { signal: AbortSignal.any([signal, drag.signal]) };
      region.addEventListener(
        "pointermove",
        ({ movementX, movementY }) => {
          touch();
          region.scrollBy({ left: -movementX, top: -movementY, behavior: "instant" });
        },
        held,
      );
      for (const end of ["pointerup", "pointercancel"] as const) region.addEventListener(end, () => drag.abort(), held);
    },
    { signal },
  );
}
