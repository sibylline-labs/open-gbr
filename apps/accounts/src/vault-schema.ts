/**
 * The tables of one passenger's vault. Triggers make `consent_events` append-only and keep an ended `saved_tickets`
 * row final. The ones on INSERT are for `INSERT OR REPLACE`, which removes the old row without running the DELETE trigger.
 */
import type { HeraMigration } from "@sibylline-labs/hera/durable-object";

export const VAULT_MIGRATIONS: readonly HeraMigration[] = [
  {
    version: 1,
    name: "vault",
    sql: [
      `CREATE TABLE vault (
        id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
        status TEXT NOT NULL CHECK (status IN ('active', 'erasing')),
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE identities (
        kind TEXT NOT NULL CHECK (kind IN ('email', 'apple', 'google')),
        subject TEXT NOT NULL,
        PRIMARY KEY (kind, subject)
      )`,
      `CREATE TABLE sessions (
        hash TEXT NOT NULL PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        device_label TEXT
      )`,
      `CREATE TABLE passkeys (
        id TEXT NOT NULL PRIMARY KEY,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL,
        rp_id TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE saved_tickets (
        utn TEXT NOT NULL PRIMARY KEY CHECK (length(utn) = 11),
        barcode233 TEXT NOT NULL,
        origin_crs TEXT NOT NULL,
        dest_crs TEXT NOT NULL,
        travel_date TEXT NOT NULL,
        fare_pence INTEGER NOT NULL CHECK (typeof(fare_pence) = 'integer' AND fare_pence >= 0),
        meta_json TEXT NOT NULL
      )`,
      `CREATE TABLE railcards (
        id TEXT NOT NULL PRIMARY KEY,
        code TEXT NOT NULL,
        label TEXT NOT NULL,
        expires_on TEXT,
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
      )`,
      "CREATE UNIQUE INDEX one_default_railcard ON railcards (is_default) WHERE is_default = 1",
      `CREATE TABLE saved_commutes (
        id TEXT NOT NULL PRIMARY KEY,
        origin_crs TEXT NOT NULL,
        dest_crs TEXT NOT NULL,
        label TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))
      )`,
      `CREATE TABLE assist_profile (
        id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
        wheelchair INTEGER NOT NULL DEFAULT 0 CHECK (wheelchair IN (0, 1)),
        ramp_needed INTEGER NOT NULL DEFAULT 0 CHECK (ramp_needed IN (0, 1)),
        visual_aid INTEGER NOT NULL DEFAULT 0 CHECK (visual_aid IN (0, 1)),
        hearing_aid INTEGER NOT NULL DEFAULT 0 CHECK (hearing_aid IN (0, 1)),
        notes TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE preferences (
        id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
        locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'cy')),
        skin TEXT,
        delay_repay_payout TEXT,
        marketing_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_in IN (0, 1))
      )`,
      `CREATE TABLE consent_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        purpose TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('granted', 'withdrawn')),
        document_version TEXT NOT NULL,
        at INTEGER NOT NULL
      )`,
      "CREATE TRIGGER consent_events_no_update BEFORE UPDATE ON consent_events BEGIN SELECT RAISE(ABORT, 'consent_events is append-only'); END",
      "CREATE TRIGGER consent_events_no_replace BEFORE INSERT ON consent_events WHEN EXISTS (SELECT 1 FROM consent_events WHERE seq = NEW.seq) BEGIN SELECT RAISE(ABORT, 'consent_events is append-only'); END",
      "CREATE TRIGGER consent_events_no_delete BEFORE DELETE ON consent_events BEGIN SELECT RAISE(ABORT, 'consent_events is append-only'); END",
    ],
  },
  {
    version: 2,
    name: "delay_repay_preference",
    sql: [
      "ALTER TABLE preferences ADD COLUMN delay_repay_scheme TEXT CHECK (delay_repay_scheme IN ('dr15', 'dr30'))",
      "ALTER TABLE preferences ADD COLUMN delay_repay_auto_claim INTEGER NOT NULL DEFAULT 0 CHECK (delay_repay_auto_claim IN (0, 1))",
      "CREATE UNIQUE INDEX one_railcard_per_code ON railcards (code)",
      "CREATE UNIQUE INDEX one_commute_per_route ON saved_commutes (origin_crs, dest_crs)",
    ],
  },
  {
    version: 3,
    name: "saved_ticket_ended",
    sql: [
      "ALTER TABLE saved_tickets ADD COLUMN status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended'))",
      "ALTER TABLE saved_tickets ADD COLUMN ended_how TEXT CHECK (ended_how IN ('refunded', 'changed', 'ended'))",
      "ALTER TABLE saved_tickets ADD COLUMN ended_paid_back_pence INTEGER CHECK (ended_paid_back_pence IS NULL OR (typeof(ended_paid_back_pence) = 'integer' AND ended_paid_back_pence >= 0))",
      "ALTER TABLE saved_tickets ADD COLUMN ended_replaced_by TEXT CHECK (ended_replaced_by IS NULL OR length(ended_replaced_by) = 11)",
      "CREATE TRIGGER saved_tickets_ended_once BEFORE UPDATE ON saved_tickets WHEN OLD.status = 'ended' BEGIN SELECT RAISE(ABORT, 'saved_tickets ended state is final'); END",
      "CREATE TRIGGER saved_tickets_ended_once_replace BEFORE INSERT ON saved_tickets WHEN EXISTS (SELECT 1 FROM saved_tickets WHERE utn = NEW.utn AND status = 'ended') BEGIN SELECT RAISE(ABORT, 'saved_tickets ended state is final'); END",
    ],
  },
];
