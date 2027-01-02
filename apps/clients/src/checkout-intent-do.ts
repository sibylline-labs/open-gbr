/**
 * One purchase an app asked for, named `intent:<ulid>`: priced by the gateway, kept for 10 minutes and spent once.
 *
 * Invariants:
 *  - It answers only the passenger it was opened for. Anyone else is told that it does not exist, as is anyone who asks for
 *    one that never was, and asking stores nothing.
 *  - Whose it is, whether it ran out and whether it was used are read in the transaction that spends it, so of any number of
 *    submissions one works.
 *  - Nothing here knows whether the app may still be served. Whoever shows or spends it asks the app first.
 *  - A day after it runs out the object empties itself. The ticket is in the vault, and the money in the ledger.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import {
  type HeraJobNames,
  type HeraJobScheduler,
  type HeraKeyedSyncTx,
  KeyedDurableObject,
  type SyncEffect,
} from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { UserId } from "../../accounts/src/contract.ts";
import { CheckoutOrder, ClientId, ClientsCodes, NewCheckout, OrderKey, Utn } from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { CHECKOUTS } from "./lifecycle.ts";
import { intentKey } from "./namer.ts";
import { answer } from "./rpc.ts";
import { INTENT_MIGRATIONS } from "./schema.ts";

const INTENT_TTL_MS = 10 * 60 * 1000;
/** How long after that it can still say what became of it. */
const KEPT_MS = 24 * 60 * 60 * 1000;

const ByPassenger = HeraSchema.closedStruct({ passenger: UserId });
const Settlement = HeraSchema.closedStruct({ passenger: UserId, utn: Utn });
const BoundOrder = HeraSchema.closedStruct({ passenger: UserId, reconcileKey: OrderKey });

type Tx = HeraKeyedSyncTx<string>;
type Row = {
  status: (typeof CHECKOUTS.states)[number];
  client_id: string;
  redirect_uri: string;
  max_pence: number;
  order_json: string;
  expires_at: number;
  utn: string | null;
  reconcile_key: string | null;
};

const StoredOrder = Schema.fromJsonString(CheckoutOrder);
const readOrder = HeraSchema.decodeSync(StoredOrder);
const writeOrder = HeraSchema.encodeSync(StoredOrder);

const heldBy = (tx: Tx, passenger: UserId) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<Row>(
      "SELECT status, client_id, redirect_uri, max_pence, order_json, expires_at, utn, reconcile_key FROM checkout WHERE id = 1 AND user_id = ?",
      [passenger],
    );
    if (row === undefined) return yield* ClientsCodes.make("intent_not_found");
    return {
      status: row.status,
      clientId: ClientId.make(row.client_id),
      redirectUri: row.redirect_uri,
      maxPence: row.max_pence,
      order: readOrder(row.order_json),
      expiresAt: row.expires_at,
      utn: row.utn,
      reconcileKey: row.reconcile_key,
    };
  });

const Base = KeyedDurableObject.configure<ClientsEnv>({ service: SERVICE, key: intentKey, migrations: INTENT_MIGRATIONS });

export class CheckoutIntentDO extends Base {
  static readonly jobs = {
    clear: (_now: number, self: CheckoutIntentDO): Effect.Effect<null, unknown> =>
      Effect.as(Effect.tryPromise({ try: () => self.purgeStorage(), catch: (error) => error }), null),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof CheckoutIntentDO>>;

  open(input: typeof NewCheckout.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const expiresAt = this.now() + INTENT_TTL_MS;
    return answer("intent.open", NewCheckout, input, ({ clientId, passenger, redirectUri, maxPence, order }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* CHECKOUTS.insert(tx, {
            id: 1,
            status: "open",
            client_id: clientId,
            user_id: passenger,
            redirect_uri: redirectUri,
            max_pence: maxPence,
            order_json: writeOrder(order),
            expires_at: expiresAt,
          });
          yield* jobs.schedule("clear", expiresAt + KEPT_MS);
          return { expiresAt };
        }),
      ), meta);
  }

  read(input: typeof ByPassenger.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("intent.read", ByPassenger, input, ({ passenger }) =>
      this.#held((tx) => tx.gen(function* () {
        const held = yield* heldBy(tx, passenger);
        return { ...held, expired: held.expiresAt <= now };
      })), meta);
  }

  /** Uses it up. What it was for is the answer, and there is no second one. */
  spend(input: typeof ByPassenger.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("intent.spend", ByPassenger, input, ({ passenger }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const { status, expiresAt, clientId, maxPence, order } = yield* heldBy(tx, passenger);
          if (status !== "open") return yield* ClientsCodes.make("intent_used");
          if (expiresAt <= now) return yield* ClientsCodes.make("intent_expired");
          yield* CHECKOUTS.transition(tx, 1, { from: ["open"], to: "spent" });
          return { clientId, maxPence, order };
        }),
      ), meta);
  }

  /** Binds the ticketing order key once while spent. Repeats with the same key or after ending change nothing. */
  recordOrder(input: typeof BoundOrder.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("intent.recordOrder", BoundOrder, input, ({ passenger, reconcileKey }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const { status, reconcileKey: kept } = yield* heldBy(tx, passenger);
          if (status === "open") return yield* ClientsCodes.make("intent_not_found");
          if (kept !== null && kept !== reconcileKey) return yield* ClientsCodes.make("intent_used");
          if (status === "spent" && kept === null) {
            yield* tx.exec("UPDATE checkout SET reconcile_key = ? WHERE id = 1 AND status = 'spent' AND reconcile_key IS NULL", [
              reconcileKey,
            ]);
          }
          return { recorded: true as const };
        }),
      ), meta);
  }

  /** Reads the intent's lifecycle status and bound order key for its owner alone. */
  order(input: typeof ByPassenger.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("intent.order", ByPassenger, input, ({ passenger }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const { status, reconcileKey } = yield* heldBy(tx, passenger);
          return { status, reconcileKey };
        }),
      ), meta);
  }

  /** Repeating it changes nothing: the first reference stands, and a refunded intent stays refunded. */
  settle(input: typeof Settlement.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("intent.settle", Settlement, input, ({ passenger, utn }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const { status } = yield* heldBy(tx, passenger);
          if (status === "open") return yield* ClientsCodes.make("intent_not_found");
          yield* CHECKOUTS.transition(tx, 1, { from: ["spent"], to: "settled", set: { utn } });
          return { settled: true as const };
        }),
      ), meta);
  }

  /** Marks a spent intent as refunded. Repeating it or calling it after settlement changes nothing. */
  refund(input: typeof ByPassenger.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("intent.refund", ByPassenger, input, ({ passenger }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const { status } = yield* heldBy(tx, passenger);
          if (status === "open") return yield* ClientsCodes.make("intent_not_found");
          yield* CHECKOUTS.transition(tx, 1, { from: ["spent"], to: "refunded" });
          return { refunded: true as const };
        }),
      ), meta);
  }

  #held<A, E>(decide: (tx: Tx) => SyncEffect<A, E>) {
    return this.isInitialized() ? this.db.transactSync(decide) : Effect.fail(ClientsCodes.make("intent_not_found"));
  }
}
export type IntentMethods = Pick<CheckoutIntentDO, "open" | "read" | "spend" | "recordOrder" | "order" | "settle" | "refund">;
