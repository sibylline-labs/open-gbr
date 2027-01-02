/** The tables of the registry's, the grants' and the purchases' objects. Each kind of object (see `namer.ts`) uses its own, and the rest stay empty. */
import { CHECKOUTS } from "./lifecycle.ts";

const single = "id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1)";
const listed = (states: readonly string[]) => states.map((state) => `'${state}'`).join(", ");

export const REGISTRY_MIGRATIONS = [
  {
    version: 1,
    name: "registry",
    sql: [
      // client: a retired app keeps its status and nothing else.
      `CREATE TABLE app (
        ${single},
        status TEXT NOT NULL CHECK (status IN ('pending_contact', 'active', 'suspended', 'deleted_retired')),
        owner_user_id TEXT,
        details_json TEXT,
        contact_verified_at INTEGER,
        created_at INTEGER,
        CHECK (status <> 'deleted_retired' OR COALESCE(owner_user_id, details_json, contact_verified_at, created_at) IS NULL)
      )`,
      `CREATE TABLE contact_code (
        ${single}, issue_id TEXT NOT NULL, code_hash TEXT NOT NULL, guesses INTEGER NOT NULL, expires_at INTEGER NOT NULL
      )`,
      // The origins whose object has been told of this app, or is about to be.
      "CREATE TABLE listed_origins (origin TEXT NOT NULL PRIMARY KEY, told INTEGER NOT NULL)",
      // origin
      "CREATE TABLE origin_apps (client_id TEXT NOT NULL PRIMARY KEY)",
      // builder
      `CREATE TABLE builder (${single}, closed_at INTEGER NOT NULL)`,
      "CREATE TABLE builder_apps (client_id TEXT NOT NULL PRIMARY KEY, added_at INTEGER NOT NULL)",
      "CREATE TABLE code_sends (id TEXT NOT NULL PRIMARY KEY, at INTEGER NOT NULL)",
      `CREATE TABLE github_state (${single}, state_hash TEXT NOT NULL, verifier TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE github_link (
        ${single}, github_id INTEGER NOT NULL, login TEXT NOT NULL, created_at TEXT NOT NULL, checked_at INTEGER NOT NULL
      )`,
      "CREATE TABLE github_releases (github_id INTEGER NOT NULL PRIMARY KEY)",
      // github
      `CREATE TABLE github_owner (${single}, user_id TEXT NOT NULL)`,
    ],
  },
  {
    version: 2,
    name: "grant_holders",
    // client: the passengers who agreed to something, for as long as the app may have to be taken back from them.
    sql: ["CREATE TABLE grant_holders (user_id TEXT NOT NULL PRIMARY KEY)"],
  },
  {
    version: 3,
    name: "quota",
    sql: [
      // client: what the app has used of one UTC day, counted in days since 1970.
      "CREATE TABLE quota (kind TEXT NOT NULL PRIMARY KEY, day INTEGER NOT NULL, used INTEGER NOT NULL)",
      // client: the last email of each kind that its contact was owed. It is still to go while `sent` is 0.
      "CREATE TABLE notices (kind TEXT NOT NULL PRIMARY KEY, owed_at INTEGER NOT NULL, sent INTEGER NOT NULL CHECK (sent IN (0, 1)))",
    ],
  },
  {
    version: 4,
    name: "grant_holders_retry",
    // client: when each passenger of a retired app is next to be told, so that one who fails holds up no other.
    sql: [
      "ALTER TABLE grant_holders ADD COLUMN next_try_at INTEGER NOT NULL DEFAULT 0",
      "CREATE INDEX grant_holders_due ON grant_holders (next_try_at)",
    ],
  },
] as const;

export const GRANTS_MIGRATIONS = [
  {
    version: 1,
    name: "grants",
    sql: [
      // user
      `CREATE TABLE closed (${single}, at INTEGER NOT NULL)`,
      "CREATE TABLE grants (id TEXT NOT NULL PRIMARY KEY, client_id TEXT NOT NULL, scopes TEXT NOT NULL, created_at INTEGER NOT NULL)",
      // A code that was used names the grant that came of it, so that a second use can end it.
      `CREATE TABLE codes (
        hash TEXT NOT NULL PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL,
        scopes TEXT NOT NULL, expires_at INTEGER NOT NULL, grant_id TEXT
      )`,
      `CREATE TABLE refresh_tokens (
        hash TEXT NOT NULL PRIMARY KEY, grant_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
        spent INTEGER NOT NULL CHECK (spent IN (0, 1))
      )`,
      "CREATE INDEX refresh_tokens_by_grant ON refresh_tokens (grant_id)",
      // client
      "CREATE TABLE assertions (jti TEXT NOT NULL PRIMARY KEY, expires_at INTEGER NOT NULL)",
    ],
  },
] as const;

export const INTENT_MIGRATIONS = [
  {
    version: 1,
    name: "checkout",
    sql: [
      `CREATE TABLE checkout (
        ${single},
        status TEXT NOT NULL CHECK (status IN ('open', 'spent', 'settled')),
        client_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        max_pence INTEGER NOT NULL,
        order_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        utn TEXT,
        CHECK ((status = 'settled') = (utn IS NOT NULL))
      )`,
    ],
  },
  {
    version: 2,
    name: "checkout_order",
    sql: [
      `CREATE TABLE checkout_v2 (
        ${single},
        status TEXT NOT NULL CHECK (status IN (${listed(CHECKOUTS.states)})),
        client_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        max_pence INTEGER NOT NULL,
        order_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        utn TEXT,
        reconcile_key TEXT,
        CHECK ((status = 'settled') = (utn IS NOT NULL))
      )`,
      `INSERT INTO checkout_v2 (id, status, client_id, user_id, redirect_uri, max_pence, order_json, expires_at, utn, reconcile_key)
        SELECT id, status, client_id, user_id, redirect_uri, max_pence, order_json, expires_at, utn, NULL FROM checkout`,
      "DROP TABLE checkout",
      "ALTER TABLE checkout_v2 RENAME TO checkout",
    ],
  },
] as const;
