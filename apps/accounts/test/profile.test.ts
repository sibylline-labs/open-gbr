import { describe, expect, test } from "bun:test";
import { RAILCARD_CODES as RAIL_CORE_CODES } from "../../../packages/rail-core/src/railcards.ts";
import { type SignedIn, RAILCARD_CODES, presentBearer } from "../src/contract.ts";
import { DAY, MINUTE, type World, makeWorld } from "./support/world.ts";

const EMAIL = "ada@example.com";

async function signedIn(world: World) {
  expect(await world.accounts.startEmail({ email: EMAIL })).toMatchObject({ ok: true });
  const code = world.mail.at(-1)?.subject.slice(0, 6) ?? "";
  const result = await world.accounts.verifyEmail({ email: EMAIL, code });
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  const user: SignedIn = result.value;
  const claim = await presentBearer(user.credential);
  if (claim === null) throw new Error("not a bearer");
  return claim;
}

const ok = <A>(result: { readonly ok: boolean; readonly value?: A }): A => {
  expect(result.ok).toBe(true);
  return result.value as A;
};

// admits: integration: the accounts Worker bundles nothing from rail-core, so only this keeps the two code lists from drifting.
test("saved Railcard codes are the codes rail-core prices", () => {
  expect([...RAILCARD_CODES]).toEqual([...RAIL_CORE_CODES]);
});

describe("saved Railcards", () => {
  // admits: boundary-io: one default and one card per code are invariants of storage, so a second write must replace, not add.
  test("keep one per code and one default", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    ok(await world.accounts.saveRailcard({ presented: claim, railcard: { code: "YNG", isDefault: true } }));
    ok(await world.accounts.saveRailcard({ presented: claim, railcard: { code: "DIS", label: "Mine", isDefault: false } }));
    const held = ok(
      await world.accounts.saveRailcard({
        presented: claim,
        railcard: { code: "NEW", expiresOn: "2027-12-31", isDefault: true },
      }),
    );
    expect(held).toEqual([
      { code: "DIS", label: "Mine", expiresOn: null, isDefault: false },
      { code: "NEW", label: "", expiresOn: "2027-12-31", isDefault: true },
      { code: "YNG", label: "", expiresOn: null, isDefault: false },
    ]);
    const again = ok(
      await world.accounts.saveRailcard({ presented: claim, railcard: { code: "DIS", label: "Renamed", isDefault: false } }),
    );
    expect(again).toHaveLength(3);
    expect(again.find(({ code }) => code === "DIS")?.label).toBe("Renamed");
    expect(ok(await world.accounts.removeRailcard({ presented: claim, code: "NEW" })).some(({ isDefault }) => isDefault)).toBe(false);
  });

  // admits: boundary-io: a code outside the list must not reach storage.
  test("refuse a code that is not one", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    const refused = await world.accounts.saveRailcard({
      presented: claim,
      railcard: { code: "XXX", isDefault: false } as never,
    });
    expect(refused.ok).toBe(false);
  });
});

describe("saved commutes", () => {
  // admits: boundary-io: the cap and the one-per-route rule are checked with the write, so a repeat must rename and not count twice.
  test("rename a route held, refuse the same station twice over, and stop at the cap", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    const save = (originCrs: string, destCrs: string, label?: string) =>
      world.accounts.saveCommute({ presented: claim, commute: { originCrs, destCrs, ...(label ? { label } : {}) } });
    ok(await save("RDG", "PAD", "Work"));
    expect(ok(await save("RDG", "PAD", "Office"))).toEqual([
      { id: expect.any(String), originCrs: "RDG", destCrs: "PAD", label: "Office" },
    ]);
    expect(await save("RDG", "RDG")).toMatchObject({ ok: false, code: "commute_refused" });
    const stations = ["EUS", "KGX", "VIC", "WAT", "LST", "MYB", "CHX", "LBG", "SVS"];
    for (const dest of stations) ok(await save("RDG", dest));
    expect(await save("RDG", "BHM")).toMatchObject({ ok: false, status: 409, code: "too_many_commutes" });
    const [first] = ok(await world.accounts.commutes(claim));
    const left = ok(await world.accounts.removeCommute({ presented: claim, id: first?.id ?? "" }));
    expect(left).toHaveLength(9);
  });
});

describe("the assist profile", () => {
  const profile = { wheelchair: true, rampNeeded: true, visualAid: false, hearingAid: false, notes: "Meet at the barrier" };
  const consent = (claim: Awaited<ReturnType<typeof signedIn>>, action: "granted" | "withdrawn") =>
    world.accounts.recordConsent({
      presented: claim,
      change: { purpose: "assist_profile", action, documentVersion: "2027-01" },
    });
  let world: World;

  // admits: boundary-io: this is health data, so it must not be stored without the passenger's consent and must go when it is withdrawn.
  test("is kept only with consent and deleted when consent is withdrawn", async () => {
    world = makeWorld();
    const claim = await signedIn(world);
    expect(await world.accounts.saveAssistProfile({ presented: claim, profile })).toMatchObject({
      ok: false,
      status: 409,
      code: "consent_required",
    });
    expect(ok(await world.accounts.assistProfile(claim))).toBeNull();
    ok(await consent(claim, "granted"));
    expect(ok(await world.accounts.saveAssistProfile({ presented: claim, profile }))).toEqual(profile);
    expect(ok(await world.accounts.assistProfile(claim))).toEqual(profile);
    ok(await consent(claim, "withdrawn"));
    expect(ok(await world.accounts.assistProfile(claim))).toBeNull();
    expect(await world.accounts.saveAssistProfile({ presented: claim, profile })).toMatchObject({ code: "consent_required" });
  });

  // admits: boundary-io: notes are free text from a person, so control characters and length are refused at the door.
  test("refuses notes that are too long or hold control characters", async () => {
    world = makeWorld();
    const claim = await signedIn(world);
    ok(await consent(claim, "granted"));
    for (const notes of ["x".repeat(501), "a\u0000b"]) {
      expect((await world.accounts.saveAssistProfile({ presented: claim, profile: { ...profile, notes } })).ok).toBe(false);
    }
  });
});

describe("Delay Repay preference", () => {
  // admits: boundary-io: a first read is null and a second write replaces, because the row is shared with other preferences.
  test("is empty until saved, and then replaced as a whole", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    expect(ok(await world.accounts.delayRepay(claim))).toBeNull();
    ok(await world.accounts.saveDelayRepay({ presented: claim, preference: { scheme: "dr30", autoClaim: true, payout: "bank_transfer" } }));
    expect(ok(await world.accounts.saveDelayRepay({ presented: claim, preference: { scheme: "dr15", autoClaim: false, payout: "rail_voucher" } }))).toEqual({
      scheme: "dr15",
      autoClaim: false,
      payout: "rail_voucher",
    });
    expect(ok(await world.accounts.delayRepay(claim))).toEqual({ scheme: "dr15", autoClaim: false, payout: "rail_voucher" });
  });
});

describe("the export and the deletion", () => {
  // admits: integration: the export is the passenger's legal copy, so every kind of stored data must be in it and no secret may be.
  test("export holds everything saved and no key or session", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    ok(await world.accounts.saveRailcard({ presented: claim, railcard: { code: "SRN", isDefault: true } }));
    ok(await world.accounts.saveCommute({ presented: claim, commute: { originCrs: "RDG", destCrs: "PAD" } }));
    ok(await world.accounts.recordConsent({ presented: claim, change: { purpose: "assist_profile", action: "granted", documentVersion: "v1" } }));
    ok(await world.accounts.saveAssistProfile({ presented: claim, profile: { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: true, notes: "" } }));
    ok(await world.accounts.saveDelayRepay({ presented: claim, preference: { scheme: "dr15", autoClaim: true, payout: "original_method" } }));
    const exported = ok(await world.accounts.exportAccount(claim));
    expect(exported).toMatchObject({
      account: { email: EMAIL, passkeys: [] },
      railcards: [{ code: "SRN", isDefault: true }],
      commutes: [{ originCrs: "RDG", destCrs: "PAD" }],
      assistProfile: { rampNeeded: true, hearingAid: true },
      delayRepay: { scheme: "dr15", autoClaim: true, payout: "original_method" },
      consents: [{ purpose: "assist_profile", action: "granted" }],
      tickets: [],
    });
    expect(JSON.stringify(exported)).not.toContain(claim.credentialHash);
  });

  // admits: boundary-io: a stolen old bearer must not be able to read everything or delete everything.
  test("deletion wipes the vault, and a read after it is refused", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    ok(await world.accounts.saveRailcard({ presented: claim, railcard: { code: "YNG", isDefault: true } }));
    expect(ok(await world.accounts.deleteAccount(claim))).toEqual({ erasing: true });
    await world.settle(MINUTE);
    await world.settle(MINUTE);
    expect(await world.accounts.exportAccount(claim)).toMatchObject({ ok: false, status: 401 });
    expect(await world.accounts.railcards(claim)).toMatchObject({ ok: false, status: 401 });
    expect(world.stored().filter((name) => name.startsWith("user:"))).toEqual([]);
  });

  test("an export is refused for a session that has ended", async () => {
    const world = makeWorld();
    const claim = await signedIn(world);
    world.pass(31 * DAY);
    expect(await world.accounts.exportAccount(claim)).toMatchObject({ ok: false, status: 401 });
  });
});
