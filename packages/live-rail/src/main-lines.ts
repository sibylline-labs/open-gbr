/**
 * The three main lines out of London, stop by stop, with the train describer area each stop is in.
 * It says which way is away from London, and the replay runs its trains on it.
 */

export interface MainLineStop {
  readonly tiploc: string;
  readonly crs: string;
  readonly name: string;
  /** Train describer area. */
  readonly area: string;
  /** Booked minutes from the stop before. */
  readonly minutes: number;
  /** False where the replay's trains pass without stopping. */
  readonly isCall: boolean;
}

export interface MainLine {
  readonly id: "GWML" | "ECML" | "WCML";
  /** Each from London. Branches of one line begin with the same stops. */
  readonly branches: readonly (readonly MainLineStop[])[];
}

type Row = readonly [tiploc: string, crs: string, name: string, area: string, minutes: number, isCall: boolean];

const stops = (rows: readonly Row[]): readonly MainLineStop[] =>
  rows.map(([tiploc, crs, name, area, minutes, isCall]) => ({ tiploc, crs, name, area, minutes, isCall }));

const EUSTON_TO_RUGBY = stops([
  ["EUSTON", "EUS", "EUSTON", "WY", 0, true],
  ["WATFDJ", "WFJ", "WATFORD JUNCTION", "WJ", 14, false],
  ["MKNSCEN", "MKC", "MILTON KEYNES CENTRAL", "R1", 17, true],
  ["RUGBY", "RUG", "RUGBY", "R2", 19, true],
]);

export const MAIN_LINES = [
  {
    id: "GWML",
    branches: [
      stops([
        ["PADTON", "PAD", "PADDINGTON", "D3", 0, true],
        ["SLOUGH", "SLO", "SLOUGH", "D6", 14, false],
        ["RDNGSTN", "RDG", "READING", "D1", 11, true],
        ["DIDCOTP", "DID", "DIDCOT PARKWAY", "D5", 13, false],
        ["SDON", "SWI", "SWINDON", "D7", 17, true],
        ["BRSTPWY", "BPW", "BRISTOL PARKWAY", "D9", 25, true],
        ["NWPTRTG", "NWP", "NEWPORT", "C1", 21, true],
        ["CRDFCEN", "CDF", "CARDIFF CENTRAL", "C2", 13, true],
      ]),
    ],
  },
  {
    id: "ECML",
    branches: [
      stops([
        ["KNGX", "KGX", "KINGS CROSS", "Y9", 0, true],
        ["STEVNGE", "SVG", "STEVENAGE", "Y8", 20, false],
        ["PBRO", "PBO", "PETERBOROUGH", "Y8", 26, true],
        ["GTHM", "GRA", "GRANTHAM", "DR", 19, false],
        ["NEWANG", "NNG", "NEWARK NORTH GATE", "DR", 9, true],
        ["DONC", "DON", "DONCASTER", "DR", 23, true],
        ["YORK", "YRK", "YORK", "Y1", 22, true],
        ["DLTN", "DAR", "DARLINGTON", "T2", 27, true],
        ["DRHM", "DHM", "DURHAM", "T2", 16, false],
        ["NWCSTLE", "NCL", "NEWCASTLE", "T1", 13, true],
        ["MRPTHRP", "MPT", "MORPETH", "MO", 14, false],
        ["ALNMOTH", "ALM", "ALNMOUTH", "AL", 13, false],
        ["BRWCKUT", "BWK", "BERWICK-UPON-TWEED", "TW", 20, true],
        ["EDINBUR", "EDB", "EDINBURGH", "EA", 42, true],
      ]),
    ],
  },
  {
    id: "WCML",
    branches: [
      [
        ...EUSTON_TO_RUGBY,
        ...stops([
          ["STAFFRD", "STA", "STAFFORD", "R3", 27, false],
          ["STOKEOT", "SOT", "STOKE-ON-TRENT", "SK", 16, true],
          ["MACLSFD", "MAC", "MACCLESFIELD", "M6", 16, true],
          ["STKP", "SPT", "STOCKPORT", "MS", 12, true],
          ["MNCRPIC", "MAN", "MANCHESTER PICCADILLY", "MP", 10, true],
        ]),
      ],
      [
        ...EUSTON_TO_RUGBY,
        ...stops([
          ["COVNTRY", "COV", "COVENTRY", "CY", 11, true],
          ["BHAMINT", "BHI", "BIRMINGHAM INTERNATIONAL", "CY", 10, true],
          ["BHAMNWS", "BHM", "BIRMINGHAM NEW STREET", "NS", 12, true],
        ]),
      ],
    ],
  },
] as const satisfies readonly MainLine[];

const order = new Map<string, number>();
for (const branch of MAIN_LINES.flatMap(({ branches }) => branches)) {
  for (const [at, area] of [...new Set(branch.map((stop) => stop.area))].entries()) order.set(area, at);
}

/** How many areas lie between London and this one on its main line, or `null` for an area on none of them. */
export const areasFromLondon = (area: string): number | null => order.get(area) ?? null;
