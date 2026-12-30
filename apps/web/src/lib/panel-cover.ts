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
  const panel = document.querySelector<HTMLElement>("[data-train-panel]");
  if (!panel) return none;
  const { right, bottom, width, height } = picture.getBoundingClientRect();
  const isBeside = panel.offsetHeight >= window.innerHeight;
  return isBeside
    ? { ...none, right: Math.min(width * MOST_COVERED, Math.max(0, right - (window.innerWidth - panel.offsetWidth))) }
    : { ...none, bottom: Math.min(height * MOST_COVERED, Math.max(0, bottom - (window.innerHeight - panel.offsetHeight))) };
}
