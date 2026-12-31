/** Which part of the country the live map asks for. */
import { GB_BOX, scopeSearch, snapBox, type LiveBox, type LiveScope } from "@open-gbr/live-rail";

export type Bounds = Omit<LiveBox, "kind">;

export const GREAT_BRITAIN: LiveScope = { kind: "gb" };

/** Trains this far out of sight are asked for too, as a share of the view, so they are there when the map moves a little. */
const MARGIN = 0.15;
/** A view of more of Britain than this may as well have all of it, and then shares its stream with everyone else who does. */
const MOST_OF_BRITAIN = 0.6;
/** A held box this many times larger than needed is given up for a smaller one. */
const TOO_ROOMY = 4;

const sizeOf = ({ west, south, east, north }: Bounds): number => (east - west) * (north - south);

/** Whether `box` holds all of `view` that is in Britain. The rest is sea. */
const covers = (box: Bounds, view: Bounds): boolean =>
  box.west <= Math.max(view.west, GB_BOX.west) &&
  box.south <= Math.max(view.south, GB_BOX.south) &&
  box.east >= Math.min(view.east, GB_BOX.east) &&
  box.north >= Math.min(view.north, GB_BOX.north);

/** What to ask for to draw `view`. It is `held` itself while that still does, because asking for another costs a new picture. */
export function scopeFor(view: Bounds, held: LiveScope): LiveScope {
  const [across, up] = [(view.east - view.west) * MARGIN, (view.north - view.south) * MARGIN];
  const box = snapBox({ west: view.west - across, south: view.south - up, east: view.east + across, north: view.north + up });
  if (box === null) return held;
  if (sizeOf(box) >= sizeOf(GB_BOX) * MOST_OF_BRITAIN) return held.kind === "gb" ? held : GREAT_BRITAIN;
  if (held.kind === "bbox" && covers(held, view) && sizeOf(held) < sizeOf(box) * TOO_ROOMY) return held;
  return scopeSearch(box) === scopeSearch(held) ? held : box;
}
