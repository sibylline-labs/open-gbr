/**
 * One single-use WebAuthn challenge, named by its own value. It is redeemed by compare-and-set, so of two copies of one
 * proof only the first is looked at. The object erases itself when the challenge's time is up.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { type HeraJobNames, type HeraJobScheduler, KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { UserId } from "./contract.ts";
import { SERVICE } from "./env.ts";
import { CEREMONIES } from "./lifecycle.ts";
import { ceremonyKey } from "./namer.ts";
import { answer } from "./rpc.ts";

const LIFETIME_MS = 5 * 60 * 1000;

const SignIn = HeraSchema.closedStruct({ purpose: Schema.Literal("sign_in") });
const SignUp = HeraSchema.closedStruct({ purpose: Schema.Literal("sign_up") });
const Enrolment = HeraSchema.closedStruct({ purpose: Schema.Literal("enrolment"), userId: UserId });

/** A sign-up is opened with the id its account will have. */
const OpenInput = Schema.Union([
  SignIn,
  HeraSchema.closedStruct({ purpose: Schema.Literal("sign_up"), userId: UserId }),
  Enrolment,
]);
/** An enrolment is redeemed for the user it was opened for. A sign-up is told its user by the ceremony. */
const RedeemInput = Schema.Union([SignIn, SignUp, Enrolment]);

const Base = KeyedDurableObject.configure({
  service: SERVICE,
  key: ceremonyKey,
  migrations: [
    {
      version: 1,
      name: "ceremony",
      sql: `CREATE TABLE ceremony (
        id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
        purpose TEXT NOT NULL,
        user_id TEXT,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'used'))
      )`,
    },
  ],
});

export class CeremonyDO extends Base {
  static readonly jobs = {
    erase: async (_now: number, self: CeremonyDO) => {
      await self.purgeStorage();
      return null;
    },
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof CeremonyDO>>;

  open(input: typeof OpenInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "ceremony.open",
      OpenInput,
      input,
      (opened) => {
        const expiresAt = this.now() + LIFETIME_MS;
        const userId = opened.purpose === "sign_in" ? null : opened.userId;
        const { db, jobs } = this;
        return db.transactSync((tx) =>
          tx.gen(function* () {
            yield* CEREMONIES.insert(tx, {
              id: 1,
              purpose: opened.purpose,
              user_id: userId,
              expires_at: expiresAt,
              status: "open",
            });
            yield* jobs.schedule("erase", expiresAt);
            return { opened: true as const };
          }),
        );
      },
      meta,
    );
  }

  /** Matches once, for the purpose and user the challenge was opened for. An unknown challenge stores nothing. */
  redeem(input: typeof RedeemInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "ceremony.redeem",
      RedeemInput,
      input,
      (asked) => {
        const now = this.now();
        const userId = asked.purpose === "enrolment" ? asked.userId : null;
        if (!this.isInitialized()) return Effect.succeed({ matched: false, userId: null });
        return this.db.transactSync((tx) =>
          tx.gen(function* () {
            const { matched } = yield* CEREMONIES.transition(tx, 1, {
              from: ["open"],
              to: "used",
              where: "purpose = ? AND (? IS NULL OR user_id = ?) AND expires_at > ?",
              params: [asked.purpose, userId, userId, now],
            });
            if (!matched) return { matched, userId: null };
            const [row] = yield* tx.query<{ user_id: string | null }>("SELECT user_id FROM ceremony WHERE id = 1");
            return { matched, userId: row?.user_id == null ? null : HeraSchema.decodeSync(UserId, row.user_id) };
          }),
        );
      },
      meta,
    );
  }
}
