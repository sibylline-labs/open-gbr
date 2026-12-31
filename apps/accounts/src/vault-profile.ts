/**
 * What a vault keeps about how a passenger travels: Railcards, commutes, the assist profile and Delay Repay choices.
 * Each function runs inside the transaction of a door that has already checked the session.
 *
 * Invariants:
 *  - A vault holds at most one default Railcard, one Railcard per code and one commute per route.
 *  - The assist profile is health data. It is written only while `assist_profile` consent is the latest word, and it is
 *    deleted in the transaction that records the withdrawal.
 */
import type { HeraKeyedSyncTx } from "@sibylline-labs/hera/durable-object";
import {
  type AssistProfile,
  AccountsCodes,
  COMMUTES_PER_USER,
  type CommuteInput,
  type DelayRepayPreference,
  type RailcardCode,
  type RailcardInput,
  type SavedCommute,
  type SavedRailcard,
  type UserId,
} from "./contract.ts";

type Tx = HeraKeyedSyncTx<UserId>;
type RailcardRow = { code: RailcardCode; label: string; expires_on: string | null; is_default: number };
type CommuteRow = { id: string; origin_crs: string; dest_crs: string; label: string };
type AssistRow = { wheelchair: number; ramp_needed: number; visual_aid: number; hearing_aid: number; notes: string };
type DelayRow = { delay_repay_payout: string | null; delay_repay_scheme: string | null; delay_repay_auto_claim: number };

export const railcards = (tx: Tx) =>
  tx.gen(function* () {
    const rows = yield* tx.query<RailcardRow>("SELECT code, label, expires_on, is_default FROM railcards ORDER BY code");
    return rows.map(
      ({ code, label, expires_on, is_default }): SavedRailcard => ({
        code,
        label,
        expiresOn: expires_on,
        isDefault: is_default === 1,
      }),
    );
  });

export const saveRailcard = (tx: Tx, { code, label, expiresOn, isDefault }: RailcardInput) =>
  tx.gen(function* () {
    if (isDefault) yield* tx.exec("UPDATE railcards SET is_default = 0 WHERE code <> ?", [code]);
    yield* tx.exec(
      `INSERT INTO railcards (id, code, label, expires_on, is_default) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (code) DO UPDATE SET label = excluded.label, expires_on = excluded.expires_on, is_default = excluded.is_default`,
      [crypto.randomUUID(), code, label ?? "", expiresOn ?? null, isDefault ? 1 : 0],
    );
    return yield* railcards(tx);
  });

export const removeRailcard = (tx: Tx, code: RailcardCode) =>
  tx.gen(function* () {
    yield* tx.exec("DELETE FROM railcards WHERE code = ?", [code]);
    return yield* railcards(tx);
  });

export const commutes = (tx: Tx) =>
  tx.gen(function* () {
    const rows = yield* tx.query<CommuteRow>("SELECT id, origin_crs, dest_crs, label FROM saved_commutes ORDER BY rowid");
    return rows.map(
      ({ id, origin_crs, dest_crs, label }): SavedCommute => ({ id, originCrs: origin_crs, destCrs: dest_crs, label }),
    );
  });

export const saveCommute = (tx: Tx, { originCrs, destCrs, label }: CommuteInput) =>
  tx.gen(function* () {
    if (originCrs === destCrs) return yield* AccountsCodes.make("commute_refused");
    const [held] = yield* tx.query<{ n: number }>("SELECT count(*) AS n FROM saved_commutes");
    const [same] = yield* tx.query<{ id: string }>(
      "SELECT id FROM saved_commutes WHERE origin_crs = ? AND dest_crs = ?",
      [originCrs, destCrs],
    );
    if (same === undefined && (held?.n ?? 0) >= COMMUTES_PER_USER) return yield* AccountsCodes.make("too_many_commutes");
    yield* tx.exec(
      `INSERT INTO saved_commutes (id, origin_crs, dest_crs, label) VALUES (?, ?, ?, ?)
       ON CONFLICT (origin_crs, dest_crs) DO UPDATE SET label = excluded.label`,
      [crypto.randomUUID(), originCrs, destCrs, label ?? ""],
    );
    return yield* commutes(tx);
  });

export const removeCommute = (tx: Tx, id: string) =>
  tx.gen(function* () {
    yield* tx.exec("DELETE FROM saved_commutes WHERE id = ?", [id]);
    return yield* commutes(tx);
  });

export const assistProfile = (tx: Tx) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<AssistRow>(
      "SELECT wheelchair, ramp_needed, visual_aid, hearing_aid, notes FROM assist_profile WHERE id = 1",
    );
    if (row === undefined) return null;
    return {
      wheelchair: row.wheelchair === 1,
      rampNeeded: row.ramp_needed === 1,
      visualAid: row.visual_aid === 1,
      hearingAid: row.hearing_aid === 1,
      notes: row.notes,
    } satisfies AssistProfile;
  });

export const saveAssistProfile = (tx: Tx, profile: AssistProfile, now: number) =>
  tx.gen(function* () {
    const [latest] = yield* tx.query<{ action: string }>(
      "SELECT action FROM consent_events WHERE purpose = 'assist_profile' ORDER BY seq DESC LIMIT 1",
    );
    if (latest?.action !== "granted") return yield* AccountsCodes.make("consent_required");
    yield* tx.exec(
      `INSERT INTO assist_profile (id, wheelchair, ramp_needed, visual_aid, hearing_aid, notes, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET wheelchair = excluded.wheelchair, ramp_needed = excluded.ramp_needed,
         visual_aid = excluded.visual_aid, hearing_aid = excluded.hearing_aid, notes = excluded.notes,
         updated_at = excluded.updated_at`,
      [
        profile.wheelchair ? 1 : 0,
        profile.rampNeeded ? 1 : 0,
        profile.visualAid ? 1 : 0,
        profile.hearingAid ? 1 : 0,
        profile.notes,
        now,
      ],
    );
    return profile;
  });

/** Withdrawn consent leaves nothing behind. */
export const clearAssistProfile = (tx: Tx) => tx.exec("DELETE FROM assist_profile");

export const delayRepay = (tx: Tx) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<DelayRow>(
      "SELECT delay_repay_payout, delay_repay_scheme, delay_repay_auto_claim FROM preferences WHERE id = 1",
    );
    if (row === undefined || row.delay_repay_payout === null || row.delay_repay_scheme === null) return null;
    return {
      scheme: row.delay_repay_scheme,
      autoClaim: row.delay_repay_auto_claim === 1,
      payout: row.delay_repay_payout,
    } as DelayRepayPreference;
  });

export const saveDelayRepay = (tx: Tx, { scheme, autoClaim, payout }: DelayRepayPreference) =>
  tx.gen(function* () {
    yield* tx.exec(
      `INSERT INTO preferences (id, delay_repay_payout, delay_repay_scheme, delay_repay_auto_claim) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET delay_repay_payout = excluded.delay_repay_payout,
         delay_repay_scheme = excluded.delay_repay_scheme, delay_repay_auto_claim = excluded.delay_repay_auto_claim`,
      [payout, scheme, autoClaim ? 1 : 0],
    );
    return { scheme, autoClaim, payout } satisfies DelayRepayPreference;
  });
