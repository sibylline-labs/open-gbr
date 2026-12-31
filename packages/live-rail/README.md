# `@open-gbr/live-rail`

Turns the raw feeds of Britain's railway into one live picture: where each train is, how late it is, what is in front of it, and whether the data can be trusted. It has no I/O, no clock and no randomness, so the same code runs in a Worker, a container, Bun and the browser.

```ts
import { applyDelta, createLiveRail, createReplay, scopeDelta } from "@open-gbr/live-rail";

const replay = createReplay({ startAt: Date.now() });
const rail = createLiveRail({ mode: "simulated", reference: replay.reference });
for (const frame of replay.advanceTo(Date.now())) rail.ingest(frame);
rail.drain(Date.now());

// The trains as of the last `drain`.
let view = rail.snapshot(Date.now(), { kind: "area", area: "D1" });

// Once a second:
for (const frame of replay.advanceTo(Date.now())) rail.ingest(frame);
const delta = scopeDelta(rail.drain(Date.now()), view.scope);
view = applyDelta(view, delta) ?? rail.snapshot(Date.now(), view.scope);
```

With live feeds, pass `mode: "live"`, the feeds you have connected as `required`, and a reference from `buildReference({ corpus, smart, signals })`. Give `ingest` each message as it arrives. `rail.setReference(next)` swaps in newer files without losing the picture.

## Feeds

| Feed | What is read | Published format |
|---|---|---|
| Network Rail TD | `CA` step, `CB` cancel, `CC` interpose, `CT` heartbeat; `SF`, `SG`, `SH` signalling bits | [TD](https://wiki.openraildata.com/index.php/TD) |
| Network Rail TRUST | `0001` activation, `0002` cancellation, `0003` movement, `0005` reinstatement | [Train Movements](https://wiki.openraildata.com/index.php/Train_Movements) |
| Network Rail VSTP | schedules made within two days of running, and their withdrawal | [VSTP](https://wiki.openraildata.com/index.php/VSTP) |
| Darwin Push Port v18 JSON | schedules, forecasts and actuals, formations, loading, station messages, deactivations, `PushPortSequence` | [RSPS5051](https://www.rspaccreditation.org/publicDocumentation.php), [RSPS5053](https://www.rspaccreditation.org/publicDocumentation.php) |
| SMART and CORPUS | which berth is at which station, and what each place is called | [Reference Data](https://wiki.openraildata.com/index.php/Reference_Data) |

A message that does not match its format is refused on its own. `ingest` returns the message type and the reason, never the contents.

The Darwin formation, loading and station-message layouts follow the published XML schema and the way the marketplace converts XML to JSON. They have not been checked against live messages. The TD, TRUST and VSTP layouts are tested on the published examples.

## Feed health

Every snapshot and delta carries a `FeedHealth`:

| Field | Meaning |
|---|---|
| `mode` | `live` or `simulated`. One simulated frame makes it `simulated` for good. |
| `health` | `fresh`, `stale` or `unavailable`, with a `reason` for the last two |
| `lastFreshAt` | When the data was last known to be good |
| `sequenceGapCount` | How many runs of Darwin messages have been lost |
| `feedsStale`, `areasStale` | Which feeds, and which signalling areas, have gone quiet |

- **Going stale:** a feed in `required` is silent for more than 45 seconds, or a Darwin sequence number is lost. Without `required`, that is TD and Darwin. VSTP can be quiet for hours and never counts. Silence is measured on the publisher's timestamps, so a frozen feed that keeps repeating itself is stale too.
- **Lost, not late:** the marketplace delivers messages out of order. A missing number counts as lost only if it has not turned up within 5 seconds.
- **Recovering:** two fresh heartbeats, at least 5 seconds apart. That outlasts a 3 second edge cache, so a client that polls always sees the warning.
- **Unavailable:** nothing for 5 minutes, or the feed is switched off with `setEnabled(false)`.

## Trains and headcodes

Headcodes such as `1A23` repeat around the country. A headcode in a berth is matched to a Darwin service only when exactly one train fits the place and time. Otherwise the train is shown with `rid: null`. A train keeps its identity as it crosses from one signalling area to the next.

A train that Darwin does not know is placed by the newest report of it, from TRUST or from a berth that SMART puts at a station, and stays there until the next. If VSTP has a schedule for its run, it gets that route, and moves along it as TRUST reports each call.

`rail.train(id)` gives calling points, coaches and loading, the delay reason, the signal ahead and the nearest train or possession in front. `calls[].arrival.minutesLate` is the figure to pass to `calculateDelayRepay` in `@open-gbr/rail-core`.

## Views

`scopeDelta` cuts a second's changes down to one view: the country (`gb`), a box (`bbox`), a signalling area or a train. A view hears about a train only when it shows it, or did. The two map views also skip a change that a map would not show, so there a train's `berths` may be from earlier, though its signalling areas are right. A snapshot plus every later delta always equals a new snapshot.

## Signalling diagrams

`rail.schematic(area)` draws an area from the steps trains have been seen to make. It is a function of those steps alone: the order they arrived in does not matter, no two berths share a place, and no line runs through a berth. Each way out to another area has a place of its own too. No published track diagram is used.

`MAIN_LINES` lists the Great Western, East Coast and West Coast main lines, stop by stop from London, with the describer area of each stop. In an area on one of them, London is on the left, also where the lines to and from it are joined, and lines that mostly lead away from it come first.

TD says only whether a signal is at danger. It does not tell yellow from green, so the states are `danger` and `clear`. Which bit belongs to which signal differs by area and must be supplied as `signals`.

## Replay

`createReplay` runs about 80 invented trains on three main lines: Paddington to Cardiff, King's Cross to Edinburgh, and Euston to Birmingham and Manchester. Some start late, some are held at signals with others queuing behind, some are cancelled, and loops close for engineering work. Routes are set ahead of each train and released behind it. The messages go through the same codecs as live ones.

Stations, signalling area codes and running times follow the real railway. Trains, berth, signal and platform numbers, bit positions and STANOX codes are invented.
