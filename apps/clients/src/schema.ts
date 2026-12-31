/** The tables of the registry's object. Each kind of object (see `namer.ts`) uses its own, and the rest stay empty. */
import { APPS } from "./lifecycle.ts";

const single = "id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1)";
const statuses = APPS.states.map((state) => `'${state}'`).join(", ");

export const REGISTRY_MIGRATIONS = [
  {
    version: 1,
    name: "registry",
    sql: [
      // client: a retired app keeps its status and nothing else.
      `CREATE TABLE app (
        ${single},
        status TEXT NOT NULL CHECK (status IN (${statuses})),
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
] as const;
