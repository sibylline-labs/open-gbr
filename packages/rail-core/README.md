# `@open-gbr/rail-core`

Pure UK rail domain code: no I/O, no clock, no randomness, money only as integer pence (`Minted<Pence>`). It is built on [Hera](https://docs.sibylline.group/hera/) core (Effect v4 LTS) and checked by [Pragma 2.0](https://docs.sibylline.group/pragma/).

## Feed files

`buildRailDataset(feeds)` takes whole feed files as text and returns a `RailDataset`. `planJourneys`, `findFares`, `searchStations`, `tripsOn`, and `optimizeJourneySplit` read from it.

| Feed | Files read | Specification |
|---|---|---|
| Timetable | `.MCA` (CIF schedules), `.MSN` (station names) | RSPS5046 P-04-02 |
| Fares | `.FFL` `.LOC` `.FSC` `.TTY` `.RTE` `.RST` `.RLC` `.RCM` `.DIS` | RSPS5045 P-02-04 |
| Routeing Guide | `.RGS` `.RGL` `.RGR` `.RGF` | RSPS5047 P-02-04 |

The specifications are on the [RSP public documentation page](https://www.rspaccreditation.org/publicDocumentation.php). The files come from the Rail Data Marketplace.

A record that does not match its layout fails with a `FeedParseError` naming the file, line and field. Files must be full refreshes: update records, and files shorter than their declared record count, are refused.

## Evaluators

All evaluators are pure zero-I/O Effect v4 `Hera.fn` operations using exact integer pence (`Minted<Pence>`) with zero floating-point currency arithmetic:

- **2-character restriction codes (`evaluateRestriction`):** Evaluates RSPS5045 `.RST` (`RD`/`RH`/`HD`/`TR`/`TD`) outward/return time windows, departure/arrival/via station targeting and station exceptions, year-wrapping date bands, weekend & UK bank-holiday lifting, and `minimumFareOnly` rules; fails closed on unknown or unverified codes.
- **Railcard discounts & minimum fares (`evaluateRailcardDiscount`):** Evaluates 16-25 (`YNG`), 26-30 (`TSU`), Two Together (`2TR`), Network (`NEW`), Senior (`SRN`), and Family & Friends (`FAM`) using RSPS7001 exact integer 5p-floor math, including the £12.00 morning minimum before 10:00 Mon–Fri with July/August exemption on 16-25 (and non-exemption on 26-30), weekend/bank-holiday/Advance exemptions, and `.RLC`/`.RCM`/`.DIS`/`.RST RR` feed overrides.
- **National Routeing Guide (`evaluatePermittedRoute`):** Checks direct trains, shortest route + 3.00 miles (`300` integer hundredths of a mile), `.RGS`/`.RGR`/`.RGL` ordered map chains without doubleback, London (`LO` / `G01`) split chains + Maltese Cross (`+`) cross-London transfer validation, and `.RGF` positive/negative easements.
- **NRCoT Condition 19 split-ticket optimizer (`findCheapestCondition19Split`, `optimizeJourneySplit`):** Splits only at scheduled public calling points (strictly excluding non-stop pass-through and pick-up/set-down-only stations), validates restrictions, Railcards, and permitted routes per segment, and returns exact `throughPence`, `splitPence`, `savingsPence`, and `bookingFeePence: 0` in `Minted<Pence>`.

Not modelled yet:

- Train associations (portions that join or divide) and fixed links such as the Tube between London terminals.
- Non-derivable fare overrides (`.NFO`).

## Seed pack

`seedFeeds()` returns a small set of feed files for three corridors, so everything runs with no Rail Data Marketplace account. It goes through the same parsers as a live feed.

**Do not use it to plan a real journey.** It holds 18 weekday trains, trimmed to the corridor, walk-up fares (including intermediate corridor legs for Condition 19 split-ticketing), RSPS5045 restriction time bands and Railcard tables, and RSPS5047 corridor routeing maps and mileage links.

| Values | Source |
|---|---|
| Train times, operators, change times | National Rail Timetable tables 020, 065, 125 and 133, 13 December 2026 to 15 May 2027 |
| The Bristol departure of the 11:38 from Bath | GWR timetable CL, same period |
| Station TIPLOC and grid reference | [NaPTAN](https://naptan.api.dft.gov.uk/), Open Government Licence v3.0 |
| NLC codes, fares, ticket and restriction codes | Walk-up fares manuals for London and Cardiff, and the restrictions list, compiled by [railwaydata.co.uk](https://www.railwaydata.co.uk/fares/gbr/) and valid from spring 2025. Rail Settlement Plan is the original source of the fares data |

What is not from a published source:

- **Train UIDs** (`S00001` onwards), **flow IDs** and **route codes `999xx`** are made up. The sources do not give the real ones. `00000` is the real code for "any permitted".
- Where a timetable prints one time for a call, the seed uses it for both arrival and departure.
- Working times are set equal to public times.
- No trains run in the seed on 24 December to 3 January, 26 to 29 March, or 3 May, because the weekday timetable does not apply then.
- Seed restriction time bands (`TR`/`TD`), Railcard tables, corridor Routeing Guide map links, and intermediate split-leg fares are synthetic fixtures derived from published UK rail rules.
