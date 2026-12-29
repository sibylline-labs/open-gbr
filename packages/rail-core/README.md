# `@open-gbr/rail-core`

Pure UK rail domain code: no I/O, no clock, no randomness, money only as integer pence. It is built on [Hera](https://docs.sibylline.group/hera/) core (Effect v4 LTS) and checked by [Pragma 2.0](https://docs.sibylline.group/pragma/).

## Feed files

`buildRailDataset(feeds)` takes whole feed files as text and returns a `RailDataset`. `planJourneys`, `findFares`, `searchStations` and `tripsOn` read from it.

| Feed | Files read | Specification |
|---|---|---|
| Timetable | `.MCA` (CIF schedules), `.MSN` (station names) | RSPS5046 P-04-02 |
| Fares | `.FFL` `.LOC` `.FSC` `.TTY` `.RTE` `.RST` `.RLC` `.RCM` `.DIS` | RSPS5045 P-02-04 |
| Routeing Guide | `.RGS` `.RGL` `.RGR` `.RGF` | RSPS5047 P-02-04 |

The specifications are on the [RSP public documentation page](https://www.rspaccreditation.org/publicDocumentation.php). The files come from the Rail Data Marketplace.

A record that does not match its layout fails with a `FeedParseError` naming the file, line and field. Files must be full refreshes: update records, and files shorter than their declared record count, are refused.

Not modelled yet:

- Train associations (portions that join or divide) and fixed links such as the Tube between London terminals.
- Non-derivable fare overrides (`.NFO`).
- Whether a restricted fare is valid on a given train. `findFares` returns the restriction with its published text and does not evaluate it.
- Railcard discounts and Routeing Guide validation. The files are parsed, but nothing applies them.

## Seed pack

`seedFeeds()` returns a small set of feed files for three corridors, so everything runs with no Rail Data Marketplace account. It goes through the same parsers as a live feed.

**Do not use it to plan a real journey.** It holds 18 weekday trains, trimmed to the corridor, and a selection of adult walk-up fares.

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
- A restriction code with no published text comes back with an empty description.
