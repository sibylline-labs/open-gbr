/** Train operating companies by their two-letter ATOC code. Company names are not translated. */
export const TOC_OPERATORS: Readonly<Record<string, string>> = {
  AW: "Transport for Wales",
  CC: "c2c",
  CH: "Chiltern Railways",
  CS: "Caledonian Sleeper",
  EM: "East Midlands Railway",
  GC: "Grand Central",
  GN: "Great Northern",
  GR: "LNER",
  GW: "Great Western Railway",
  GX: "Gatwick Express",
  HT: "Hull Trains",
  HX: "Heathrow Express",
  IL: "Island Line",
  LD: "Lumo",
  LE: "Greater Anglia",
  LF: "Lumo",
  LM: "West Midlands Trains",
  LN: "London Northwestern Railway",
  LO: "London Overground",
  LS: "Locomotive Services",
  LT: "London Underground",
  ME: "Merseyrail",
  NT: "Northern",
  SE: "Southeastern",
  SN: "Southern",
  SR: "ScotRail",
  SW: "South Western Railway",
  TL: "Thameslink",
  TP: "TransPennine Express",
  TW: "Tyne & Wear Metro",
  VT: "Avanti West Coast",
  XC: "CrossCountry",
  XR: "Elizabeth line",
};

export const operatorName = (code: string): string => TOC_OPERATORS[code] ?? code;

/** How a ticket marks a rail-replacement bus, after its company's name. */
export const RAIL_REPLACEMENT = " (rail replacement bus)";

/** The code behind a name that `operatorName` gave, or `undefined` for a name it never gives. */
export const operatorCode = (name: string): string | undefined =>
  Object.keys(TOC_OPERATORS).find((code) => TOC_OPERATORS[code] === name) ?? (/^[A-Z0-9]{2}$/.test(name) ? name : undefined);
