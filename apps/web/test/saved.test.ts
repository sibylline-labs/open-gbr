import { describe, expect, test } from "bun:test";
import { parseJourneySearch, toApiQuery, toPlannable, withDefaultRailcard } from "../src/lib/journey-search.ts";
import { commuteName, defaultRailcard } from "../src/lib/saved.ts";

const card = (code: "YNG" | "DIS", isDefault: boolean, expiresOn: string | null = null) => ({ code, label: "", expiresOn, isDefault });

const nameOf = (crs: string) => crs.toLowerCase();

describe("the saved default Railcard", () => {
  // admits: algorithmic: expiry is a date comparison, and a card on its last day still counts.
  test("is the default card, unless its last day has gone", () => {
    expect(defaultRailcard([card("YNG", false), card("DIS", true)], "2027-01-04")).toBe("DIS");
    expect(defaultRailcard([card("DIS", true, "2027-01-04")], "2027-01-04")).toBe("DIS");
    expect(defaultRailcard([card("DIS", true, "2027-01-03")], "2027-01-04")).toBeNull();
    expect(defaultRailcard([card("YNG", false)], "2027-01-04")).toBeNull();
    expect(defaultRailcard(undefined, "2027-01-04")).toBeNull();
  });

  // admits: boundary-io: the address is the only record of a search, so `none` must survive it and must never reach the fare query.
  test("fills in an address that names no Railcard, and leaves `none` and a named one alone", () => {
    const search: { from: string; to: string; date: string; railcard?: "none" | "DIS" | "YNG" } = { from: "RDG", to: "PAD", date: "2027-01-12" };
    expect(withDefaultRailcard(search, "DIS")).toEqual({ ...search, railcard: "DIS" });
    expect(withDefaultRailcard({ ...search, railcard: "none" }, "DIS").railcard).toBe("none");
    expect(withDefaultRailcard({ ...search, railcard: "YNG" }, "DIS").railcard).toBe("YNG");
    expect(withDefaultRailcard(search, null)).toBe(search);
    expect(parseJourneySearch({ ...search, railcard: "none" }).railcard).toBe("none");
    expect(parseJourneySearch({ ...search, railcard: "dis" }).railcard).toBe("DIS");
    expect(parseJourneySearch({ ...search, railcard: "bogus" }).railcard).toBeUndefined();
    const plan = (railcard: "none" | "DIS") => toApiQuery(toPlannable({ ...search, railcard })!);
    expect(plan("none")).not.toContain("railcard");
    expect(plan("DIS")).toContain("railcard=DIS");
  });

  test("names a commute by its label, else its two stations", () => {
    const route = { id: "x", originCrs: "RDG", destCrs: "PAD" };
    expect(commuteName({ ...route, label: "Work" }, nameOf)).toBe("Work");
    expect(commuteName({ ...route, label: "" }, nameOf)).toBe("rdg \u2192 pad");
  });
});
