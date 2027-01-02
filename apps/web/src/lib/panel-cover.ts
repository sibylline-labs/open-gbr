/** The page has stopped scrolling when it has not moved for this long. */
const STILL_MS = 100;
const FRAME_MS = 16;
/** The camera aims at what is left of a picture, and there is always this much less than all of it. */
const MOST_COVERED = 0.7;

export interface Cover {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** How much of a picture lies under the train's panel, going by where the panel comes to rest and not where it is now. */
export function coverOf(picture: HTMLElement): Cover {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  // One that is closing is still there while it slides away.
  const panel = document.querySelector<HTMLElement>("[data-train-panel][data-open]");
  if (!panel) return none;
  const { right, bottom, width, height } = picture.getBoundingClientRect();
  // Beside the page on a wide window, under it on a narrow one. It starts below the site header, so its height says nothing.
  const isBeside = matchMedia("(min-width: 64rem)").matches;
  return isBeside
    ? { ...none, right: Math.min(width * MOST_COVERED, Math.max(0, right - (window.innerWidth - panel.offsetWidth))) }
    : { ...none, bottom: Math.min(height * MOST_COVERED, Math.max(0, bottom - (window.innerHeight - panel.offsetHeight))) };
}

/**
 * How much of the map lies under the train's panel or outside the visible window (below the bottom edge or behind the masthead),
 * so a followed train stays centered in the part the visitor can actually see.
 */
export function mapCoverOf(picture: HTMLElement): Cover {
  const cover = coverOf(picture);
  if (!matchMedia("(min-width: 64rem)").matches) return cover;
  const { top: picTop, bottom, height } = picture.getBoundingClientRect();
  const mastheadBottom = document.querySelector<HTMLElement>(".site-masthead")?.getBoundingClientRect().bottom ?? 0;
  const rawTop = Math.max(0, mastheadBottom - picTop);
  const rawBottom = Math.max(0, bottom - window.innerHeight);
  const maxVertical = height * MOST_COVERED;
  const totalVertical = rawTop + rawBottom;
  const scale = totalVertical > maxVertical ? maxVertical / totalVertical : 1;
  return { ...cover, top: rawTop * scale, bottom: rawBottom * scale };
}

/** Calls `measure` when the page comes to rest, and again each time it has scrolled. */
export function whenStill(measure: () => void, signal: AbortSignal): void {
  // On a wide window a panel opens beside the page and never scrolls it. It has its size by the next frame.
  let timer = setTimeout(measure, matchMedia("(min-width: 64rem)").matches ? FRAME_MS : STILL_MS);
  const wait = (): void => {
    clearTimeout(timer);
    timer = setTimeout(measure, STILL_MS);
  };
  window.addEventListener("scroll", wait, { signal, passive: true });
  signal.addEventListener("abort", () => clearTimeout(timer));
}
