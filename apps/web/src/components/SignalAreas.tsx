import { Link } from "@tanstack/react-router";
import { MAIN_LINES, type LiveTrain, type MainLine, type MainLineStop } from "@open-gbr/live-rail";
import { ArrowRight, CircleX, Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import { areaLabel, areaName, livePlacesByArea, stopSearchText, type AreaPlace } from "../lib/signal-areas.ts";
import { stationName } from "../lib/stations.ts";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/sibylline-cn";
import { CONTROL } from "@/lib/sibylline-control";

/** Each signalling area with a train in it, and how many. A train near a boundary is in two. */
function trainsByArea(trains: readonly LiveTrain[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { berths } of trains) {
    for (const area of new Set(berths.map((berth) => berth.area))) counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  return counts;
}

const TOC_KEYS = {
  GWML: { toc: "signals.tocGWML", line: "signals.lineGWML", dir: "signals.dirWestEast", keywords: "gwr gwml great western railway main line" },
  ECML: { toc: "signals.tocECML", line: "signals.lineECML", dir: "signals.dirNorthSouth", keywords: "lner ecml east coast main line" },
  WCML: { toc: "signals.tocWCML", line: "signals.lineWCML", dir: "signals.dirNorthSouth", keywords: "avanti wcml west coast main line" },
} as const satisfies Readonly<Record<MainLine["id"], { readonly toc: Parameters<typeof t>[1]; readonly line: Parameters<typeof t>[1]; readonly dir: Parameters<typeof t>[1]; readonly keywords: string }>>;

interface AreaStop {
  readonly area: string;
  readonly label: string;
  readonly search: string;
}

/** Groups a branch's stops by signalling area and reverses them so travel flows left-to-right into London. */
function buildAreaStops(stops: readonly MainLineStop[], locale: Locale): readonly AreaStop[] {
  const reversed = [...stops].toReversed();
  const grouped = new Map<string, MainLineStop[]>();
  for (const stop of reversed) {
    const existing = grouped.get(stop.area);
    if (existing) existing.push(stop);
    else grouped.set(stop.area, [stop]);
  }
  return [...grouped.entries()].map(([area, areaStops]) => ({
    area,
    label: areaLabel(areaStops, locale),
    search: [area, ...areaStops.map((stop) => stopSearchText(stop, locale))].join(" ").toLowerCase(),
  }));
}

interface CorridorModel {
  readonly id: MainLine["id"];
  readonly tocName: string;
  readonly lineName: string;
  readonly direction: string;
  readonly search: string;
  readonly trunk: readonly AreaStop[];
  readonly branches: readonly { readonly name: string; readonly stops: readonly AreaStop[] }[];
  readonly allAreas: readonly string[];
}

function buildCorridors(locale: Locale): readonly CorridorModel[] {
  return MAIN_LINES.map(({ id, branches }) => {
    const meta = TOC_KEYS[id];
    const tocName = t(locale, meta.toc);
    const lineName = t(locale, meta.line);
    const direction = t(locale, meta.dir);
    const builtBranches = branches.map((branch) => buildAreaStops(branch, locale));
    const [first, ...rest] = builtBranches;
    const trunk = rest.length === 0 ? first! : first!.filter(({ area }) => rest.every((branch) => branch.some((stop) => stop.area === area)));
    const trunkAreas = new Set(trunk.map(({ area }) => area));
    const uniqueBranches =
      rest.length === 0
        ? []
        : branches.map((branch, index) => ({
            name: stationName(branch.at(-1)!.crs, locale),
            stops: builtBranches[index]!.filter(({ area }) => !trunkAreas.has(area)),
          }));
    const allAreas = [...new Set([...uniqueBranches.flatMap(({ stops }) => stops.map(({ area }) => area)), ...trunk.map(({ area }) => area)])];
    return {
      id,
      tocName,
      lineName,
      direction,
      search: `${tocName} ${lineName} ${meta.keywords}`.toLowerCase(),
      trunk,
      branches: uniqueBranches,
      allAreas,
    };
  });
}

interface HorizontalTrackProps {
  readonly locale: Locale;
  readonly label: string;
  readonly stops: readonly AreaStop[];
  readonly counts: ReadonlyMap<string, number>;
  /** Connects the right end into a converging trunk rail. */
  readonly joinEnd?: boolean;
  /** Connects the left end from converging branch rails. */
  readonly joinStart?: boolean;
  readonly className?: string;
}

/** A horizontal route strip: circle nodes along a continuous rail line, scrollable on narrow viewports. */
function HorizontalTrack({ locale, label, stops, counts, joinEnd = false, joinStart = false, className }: HorizontalTrackProps) {
  return (
    <ScrollRegion label={label} className={cn("-mx-1 px-1 pb-1 focus-visible:-outline-offset-2", className)}>
      <ol aria-label={label} className="flex w-full list-none items-stretch p-0">
        {stops.map(({ area, label: stationLabel }, index) => {
          const count = counts.get(area) ?? 0;
          const isFirst = index === 0;
          const isLast = index === stops.length - 1;
          const leftRail = !isFirst ? "bg-accent" : joinStart ? "bg-transparent lg:bg-accent" : "bg-transparent";
          const rightRail = !isLast ? "bg-accent" : joinEnd ? "bg-transparent lg:bg-accent" : "bg-transparent";
          return (
            <li key={area} className={cn("flex min-w-28 flex-1 flex-col", stops.length === 1 && "max-w-56")}>
              <Link
                to="/live"
                search={{ view: "signals", area }}
                resetScroll={false}
                className="group/stop flex h-full flex-col gap-2 rounded-xs py-2 text-ink no-underline hover:bg-sunken focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
              >
                {/* Station name stays first in DOM so the link's accessible name begins with the station. */}
                <span className="px-3 text-ui leading-snug font-semibold text-ink">{stationLabel}</span>
                <span aria-hidden="true" className="order-first flex h-5 w-full items-center">
                  <span className={cn("h-1 w-3 shrink-0", leftRail)} />
                  <span
                    className={cn(
                      "relative z-10 size-3.5 shrink-0 rounded-[50%] border-3 border-accent transition-transform duration-(--time-press) ease-out group-hover/stop:scale-110",
                      count > 0 ? "bg-accent" : "bg-panel",
                    )}
                  />
                  <span className={cn("h-1 flex-1", rightRail)} />
                </span>
                <span className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 px-3">
                  <Badge tone={count > 0 ? "accent" : "neutral"} className="font-mono">
                    {area}
                  </Badge>
                  <span className="text-micro whitespace-nowrap text-ink-2 tabular-nums">{t(locale, "signals.trains", { count })}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </ScrollRegion>
  );
}

interface AreaChipGridProps {
  readonly locale: Locale;
  readonly areas: readonly string[];
  readonly counts: ReadonlyMap<string, number>;
  readonly hints?: ReadonlyMap<string, string>;
}

function AreaChipGrid({ locale, areas, counts, hints }: AreaChipGridProps) {
  return (
    <ul className="grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
      {areas.map((area) => {
        const hint = hints?.get(area);
        return (
          <li key={area}>
            <Link
              to="/live"
              search={{ view: "signals", area }}
              resetScroll={false}
              className={buttonVariants({ variant: "secondary", className: "grid w-full gap-0.5 px-3 py-2 text-center" })}
            >
              <span className="font-mono font-semibold">{t(locale, "signals.area", { area })}</span>
              {hint !== undefined && <span className="truncate text-micro font-normal text-ink-2">{hint}</span>}
              <span className="text-micro font-normal text-ink-2 tabular-nums">{t(locale, "signals.trains", { count: counts.get(area) ?? 0 })}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function matchingPlaceHint(places: readonly AreaPlace[] | undefined, query: string): string | undefined {
  if (!places || query === "") return undefined;
  return places.find((place) => place.search.includes(query))?.label;
}

/**
 * Every signalling area to choose from: a live search bar at the top, each TOC corridor stacked
 * vertically with its stops flowing horizontally toward London, and non-main-line areas in a
 * collapsible section with a live code filter.
 */
export function SignalAreas({ locale, trains }: { readonly locale: Locale; readonly trains: readonly LiveTrain[] }) {
  const [query, setQuery] = useState("");
  const [codeFilter, setCodeFilter] = useState("");
  const queryRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => trainsByArea(trains), [trains]);
  const corridors = useMemo(() => buildCorridors(locale), [locale]);
  const placesByArea = useMemo(() => livePlacesByArea(trains, locale), [trains, locale]);
  const others = useMemo(() => [...counts.keys()].filter((area) => areaName(area, locale) === null).toSorted(), [counts, locale]);

  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery !== "";

  const visibleCorridors = useMemo(() => {
    if (!isSearching) return corridors;
    return corridors.flatMap((corridor) => {
      if (corridor.search.includes(normalizedQuery)) return [corridor];
      const matchesStop = (stop: AreaStop) => stop.search.includes(normalizedQuery);
      const branches = corridor.branches
        .map((branch) => ({ ...branch, stops: branch.stops.filter(matchesStop) }))
        .filter((branch) => branch.stops.length > 0);
      const trunk = corridor.trunk.filter(matchesStop);
      if (branches.length === 0 && trunk.length === 0) return [];
      return [{ ...corridor, branches, trunk }];
    });
  }, [corridors, isSearching, normalizedQuery]);

  const { matchedOthers, matchedHints } = useMemo(() => {
    if (!isSearching) return { matchedOthers: [] as readonly string[], matchedHints: new Map<string, string>() };
    const matched: string[] = [];
    const hints = new Map<string, string>();
    for (const area of others) {
      const codeMatch = area.toLowerCase().includes(normalizedQuery);
      const placeHint = matchingPlaceHint(placesByArea.get(area), normalizedQuery);
      if (codeMatch || placeHint !== undefined) {
        matched.push(area);
        if (!codeMatch && placeHint !== undefined) hints.set(area, placeHint);
      }
    }
    return { matchedOthers: matched, matchedHints: hints };
  }, [isSearching, others, normalizedQuery, placesByArea]);

  const normalizedCode = codeFilter.trim().toLowerCase();
  const filteredOthers = useMemo(
    () => (normalizedCode === "" ? others : others.filter((area) => area.toLowerCase().includes(normalizedCode))),
    [others, normalizedCode],
  );

  const hasResults = visibleCorridors.length > 0 || (isSearching && matchedOthers.length > 0);

  return (
    <div className="grid gap-6">
      <div className="grid gap-4 sm:flex sm:items-end sm:justify-between sm:gap-6">
        <p className="max-w-copy text-body text-ink-2">{t(locale, "signals.lead")}</p>
        <Field label={t(locale, "signals.search")} className="w-full sm:max-w-sm">
          <div
            data-search-box=""
            className={cn(
              CONTROL,
              "flex h-11 items-center overflow-hidden p-0 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus",
            )}
          >
            <Search aria-hidden="true" className="ml-3 size-4 shrink-0 text-ink-3" />
            <Input
              ref={queryRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={t(locale, "signals.searchPlaceholder")}
              className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-2.5 shadow-none outline-none focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {query !== "" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t(locale, "search.clearStation")}
                className="h-full w-11 shrink-0 rounded-none border-0 shadow-none hover:bg-transparent hover:text-ink focus-visible:-outline-offset-2"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  setQuery("");
                  queryRef.current?.focus({ preventScroll: true });
                }}
              >
                <CircleX aria-hidden="true" />
              </Button>
            )}
          </div>
        </Field>
      </div>

      {!hasResults && isSearching ? (
        <p role="status" className="rounded-lg border border-hairline-strong bg-panel px-5 py-8 text-body text-ink-2">
          {t(locale, "signals.searchNone")}
        </p>
      ) : (
        <div className="grid gap-5">
          {visibleCorridors.map((corridor) => {
            const totalTrains = corridor.allAreas.reduce((sum, area) => sum + (counts.get(area) ?? 0), 0);
            const hasBranches = corridor.branches.length > 0;
            const hasTrunk = corridor.trunk.length > 0;
            return (
              <section key={corridor.id} aria-labelledby={`corridor-${corridor.id}`} className="grid gap-4 rounded-lg border border-hairline-strong bg-panel p-4 sm:p-5">
                <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-hairline pb-3">
                  <div className="min-w-0">
                    <h2 id={`corridor-${corridor.id}`} className="type-h3 text-ink">
                      {corridor.tocName}
                    </h2>
                    <p className="text-ui text-ink-2">{corridor.lineName}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="accent">{corridor.direction}</Badge>
                    <Badge tone="neutral">{t(locale, "signals.trains", { count: totalTrains })}</Badge>
                  </div>
                </header>

                {hasBranches ? (
                  <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_auto_minmax(0,1fr)] lg:items-center lg:gap-0">
                    <div className="grid min-w-0 gap-3">
                      {corridor.branches.map((branch) => (
                        <div key={branch.name} className="grid min-w-0 gap-1">
                          <h3 className="text-micro font-semibold tracking-wide text-ink-2 uppercase">{branch.name}</h3>
                          <HorizontalTrack
                            locale={locale}
                            label={branch.name}
                            stops={branch.stops}
                            counts={counts}
                            joinEnd={!isSearching && hasTrunk}
                          />
                        </div>
                      ))}
                    </div>
                    {hasTrunk && !isSearching && (
                      <div aria-hidden="true" className="hidden h-full items-center justify-center px-2 lg:flex">
                        <span className="h-3/4 w-px bg-hairline-strong" />
                        <ArrowRight className="-ml-2 size-4 text-accent" />
                      </div>
                    )}
                    {hasTrunk && (
                      <div className="grid min-w-0 gap-1">
                        {!isSearching && (
                          <h3 className="text-micro font-semibold tracking-wide text-ink-2 uppercase">{corridor.lineName}</h3>
                        )}
                        <HorizontalTrack
                          locale={locale}
                          label={corridor.tocName}
                          stops={corridor.trunk}
                          counts={counts}
                          joinStart={!isSearching}
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <HorizontalTrack locale={locale} label={corridor.tocName} stops={corridor.trunk} counts={counts} />
                )}
              </section>
            );
          })}
        </div>
      )}

      {isSearching && matchedOthers.length > 0 && (
        <section className="grid gap-3">
          <h2 className="type-ui font-semibold text-ink">{t(locale, "signals.otherAreasCount", { count: matchedOthers.length })}</h2>
          <AreaChipGrid locale={locale} areas={matchedOthers} counts={counts} hints={matchedHints} />
        </section>
      )}

      {!isSearching && others.length > 0 && (
        <Disclosure defaultOpen={false} summary={t(locale, "signals.otherAreasCount", { count: others.length })}>
          <div className="grid gap-4 pt-2">
            <Field label={t(locale, "signals.filterCode")} className="max-w-xs">
              <div
                data-search-box=""
                className={cn(
                  CONTROL,
                  "flex h-11 items-center overflow-hidden p-0 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus",
                )}
              >
                <Search aria-hidden="true" className="ml-3 size-4 shrink-0 text-ink-3" />
                <Input
                  ref={codeRef}
                  type="search"
                  value={codeFilter}
                  onChange={(event) => setCodeFilter(event.currentTarget.value)}
                  placeholder={t(locale, "signals.filterCodePlaceholder")}
                  className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-2.5 font-mono shadow-none outline-none focus-visible:outline-none [&::-webkit-search-cancel-button]:hidden"
                />
                {codeFilter !== "" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t(locale, "search.clearStation")}
                    className="h-full w-11 shrink-0 rounded-none border-0 shadow-none hover:bg-transparent hover:text-ink focus-visible:-outline-offset-2"
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setCodeFilter("");
                      codeRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    <CircleX aria-hidden="true" />
                  </Button>
                )}
              </div>
            </Field>
            {filteredOthers.length > 0 ? (
              <AreaChipGrid locale={locale} areas={filteredOthers} counts={counts} />
            ) : (
              <p role="status" className="text-ui text-ink-2">
                {t(locale, "signals.searchNone")}
              </p>
            )}
          </div>
        </Disclosure>
      )}
    </div>
  );
}
