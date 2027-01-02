/**
 * Deploys the 10-Worker Open GBR stack to Cloudflare Workers using the official GA `cf` CLI
 * (`cloudflare.config.ts`, zero `wrangler`), ensures US-jurisdiction queues exist, uploads
 * ephemeral test-only Worker signing secrets via stdin (never committed or logged), and runs
 * live HTTPS smoke verification against the deployed domain.
 *
 * Account targeting is strictly runtime-only via `CLOUDFLARE_ACCOUNT_ID` — never commit an
 * account ID or secret to this public MIT repository.
 *
 * Usage:
 *   CLOUDFLARE_ACCOUNT_ID=<32-hex-id> bun scripts/deploy.ts
 *   CLOUDFLARE_ACCOUNT_ID=<32-hex-id> bun scripts/deploy.ts --dry-run
 *   CLOUDFLARE_ACCOUNT_ID=<32-hex-id> bun scripts/deploy.ts --rotate-secrets
 *   bun scripts/deploy.ts --smoke-only [--domain opengbr.sibylline.group]
 */

import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { join, resolve } from "node:path";
import { FEED_SECRETS } from "../apps/live-ingest/src/contract.ts";
import { buildAllWorkers, readBuiltWorkerInfo } from "./build-workers.ts";

export interface DeployTarget {
  readonly appDir: string;
  readonly workerName: string;
  readonly secrets: readonly {
    readonly name: string;
    readonly optional?: boolean;
    /** The Worker ignores a shorter value, so one is refused before anything is deployed. */
    readonly minLength?: number;
    /** What a value looks like, when the Worker takes one shape only. */
    readonly shape?: RegExp;
    /** Makes a value of that shape. Without it, a missing secret is made of random text. */
    readonly make?: () => string;
    /** Every Worker that lists this name has to hold one value, so a new one is given to all of them or to none. */
    readonly shared?: true;
    /** Printed as a warning when this optional secret is missing from both env and Cloudflare. */
    readonly missingNote?: string;
    /** Label used in the OK status line when an optional secret is unset (defaults to "fixture mode"). */
    readonly unsetLabel?: string;
  }[];
}

export interface QueueSpec {
  readonly name: string;
  readonly jurisdiction: "us";
}

export interface DeployOptions {
  readonly dryRun: boolean;
  readonly skipSmoke: boolean;
  readonly smokeOnly: boolean;
  readonly rotateSecrets: boolean;
  readonly domain: string;
  readonly help: boolean;
}

/** One ES256 key as the clients Worker reads its keyring: a version, and the PKCS#8 private key in hex. */
export const newSigningKeys = (): string =>
  `v1:${generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "der" }).toString("hex")}`;

/** Required queues created before deploying Workers (DLQ first, US jurisdiction). */
export const REQUIRED_QUEUES: readonly QueueSpec[] = [
  { name: "rail-events-dlq", jurisdiction: "us" },
  { name: "rail-events", jurisdiction: "us" },
  { name: "tis-events-dlq", jurisdiction: "us" },
  { name: "tis-events", jurisdiction: "us" },
];

/**
 * Topological deploy order so Service Binding targets exist before callers upload:
 *   1. Leaf Workers (`tis`, `journey`, `live-ingest` with its container, `accounts`, `clients`)
 *   2. `darwin-ingest`, which binds `live-ingest` and `tis`
 *   3. Edge Gateway (`gateway`, binds all six)
 *   4. Passenger Web BFF (`web`, binds `gateway`, owns custom domain)
 * `checkDeployOrder` holds the list to the bindings in the built bundles.
 */
export const DEPLOY_ORDER: readonly DeployTarget[] = [
  {
    appDir: "apps/tis",
    workerName: "open-gbr-tis",
    secrets: [
      { name: "TIS_ATTESTATION_KEY", shared: true, minLength: 16 },
      // Where an order waiting for an operator is emailed. Without it, alerts go to logs only.
      { name: "OPERATOR_ALERT_EMAIL", optional: true, unsetLabel: "log-only alerts" },
    ],
  },
  {
    appDir: "apps/journey",
    workerName: "open-gbr-journey",
    secrets: [],
  },
  {
    appDir: "apps/live-ingest",
    workerName: "open-gbr-live-ingest",
    secrets: FEED_SECRETS.map((name) => ({ name, optional: true })),
  },
  {
    appDir: "apps/darwin-ingest",
    workerName: "open-gbr-darwin-ingest",
    secrets: [
      { name: "RDM_DARWIN_API_KEY", optional: true },
      // Signs automated Delay Repay events for `open-gbr-tis`, which refuses them under any other value.
      { name: "TIS_ATTESTATION_KEY", shared: true, minLength: 16 },
    ],
  },
  {
    appDir: "apps/accounts",
    workerName: "open-gbr-accounts",
    secrets: [{ name: "OTP_PEPPER", minLength: 32 }],
  },
  {
    appDir: "apps/clients",
    workerName: "open-gbr-clients",
    secrets: [
      { name: "OTP_PEPPER", minLength: 32 },
      // To change keys with no token refused, set `v1:<old>,v2:<new>`, and drop v1 five minutes later.
      { name: "OAUTH_JWT_SIGNING_KEY", shape: /^v[1-9]\d*:[0-9a-f]+(,v[1-9]\d*:[0-9a-f]+)*$/i, make: newSigningKeys },
      // Set both to make builders link a GitHub account before they register an app.
      { name: "GITHUB_OAUTH_CLIENT_ID", optional: true },
      { name: "GITHUB_OAUTH_CLIENT_SECRET", optional: true },
    ],
  },
  {
    appDir: "apps/campaign",
    workerName: "open-gbr-campaign",
    secrets: [{ name: "OTP_PEPPER", minLength: 32 }],
  },
  {
    appDir: "apps/chat",
    workerName: "open-gbr-chat",
    secrets: [
      // Without both, the concierge answers 503 and every other route is unaffected.
      { name: "CHAT_LLM_API_KEY", optional: true },
      { name: "CHAT_LLM_BASE_URL", optional: true },
    ],
  },
  {
    appDir: "apps/gateway",
    workerName: "open-gbr-gateway",
    secrets: [
      { name: "SESSION_SIGNING_KEY" },
      // Signs sales, Delay Repay claims, refunds, changes, and operator recovery decisions for `open-gbr-tis`.
      { name: "TIS_ATTESTATION_KEY", shared: true, minLength: 16 },
      // Opens the routes that suspend an app or settle an order in review. Without it they refuse everyone.
      {
        name: "OPERATOR_ADMIN_TOKEN",
        optional: true,
        minLength: 32,
        missingNote: "orders in review cannot be settled",
      },
      { name: "GOOGLE_WALLET_ISSUER_ID", optional: true },
      { name: "GOOGLE_WALLET_SERVICE_ACCOUNT_KEY", optional: true },
    ],
  },
  {
    appDir: "apps/web",
    workerName: "open-gbr-web",
    secrets: [],
  },
];

const DEFAULT_DOMAIN = "opengbr.sibylline.group";
const ACCOUNT_ID_RE = /^[0-9a-f]{32}$/i;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const ROOT = resolve(import.meta.dir, "..");
const CF_BIN = join(ROOT, "node_modules", ".bin", "cf");

export function validateAccountId(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!ACCOUNT_ID_RE.test(trimmed)) {
    throw new Error(
      "CLOUDFLARE_ACCOUNT_ID must be set at runtime to a 32-character hex Cloudflare account ID (never committed to git).",
    );
  }
  return trimmed;
}

export function parseDeployArgs(argv: readonly string[]): DeployOptions {
  let dryRun = false;
  let skipSmoke = false;
  let smokeOnly = false;
  let rotateSecrets = false;
  let domain = DEFAULT_DOMAIN;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--skip-smoke") {
      skipSmoke = true;
    } else if (arg === "--smoke-only") {
      smokeOnly = true;
    } else if (arg === "--rotate-secrets") {
      rotateSecrets = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--domain") {
      const next = argv[i + 1];
      if (!next || !HOSTNAME_RE.test(next)) {
        throw new Error(`--domain requires a valid hostname (got ${JSON.stringify(next ?? "")})`);
      }
      domain = next;
      i += 1;
    } else if (arg.startsWith("--domain=")) {
      const val = arg.slice("--domain=".length);
      if (!HOSTNAME_RE.test(val)) {
        throw new Error(`--domain requires a valid hostname (got ${JSON.stringify(val)})`);
      }
      domain = val;
    } else {
      throw new Error(`Unknown flag: ${arg}. Run with --help for usage.`);
    }
  }

  return { dryRun, skipSmoke, smokeOnly, rotateSecrets, domain, help };
}

/**
 * Extracts the JSON array/object emitted by `cf` CLI commands that prefix pagination
 * metadata (such as `result_info: {...}\n[...]`) before the JSON body.
 */
export function parseCfJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as unknown;
  }
  const lines = trimmed.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = lines.slice(i).join("\n").trim();
    if (candidate.startsWith("[") || candidate.startsWith("{")) {
      return JSON.parse(candidate) as unknown;
    }
  }
  throw new Error(`Unable to parse JSON payload from cf output: ${trimmed.slice(0, 200)}`);
}

function resolveCfBin(): string {
  return existsSync(CF_BIN) ? CF_BIN : "cf";
}

function runCf(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly accountId: string;
    readonly stdin?: string;
    readonly allowError?: boolean;
  },
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(resolveCfBin(), [...args], {
    cwd: options.cwd ?? ROOT,
    env: {
      ...process.env,
      CI: "true",
      CLOUDFLARE_ACCOUNT_ID: options.accountId,
    },
    ...(options.stdin === undefined ? {} : { input: options.stdin }),
    encoding: "utf8",
  });
  const status = res.status ?? 1;
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  if (status !== 0 && !options.allowError) {
    const detail = `${stderr}\n${stdout}`.trim();
    throw new Error(`cf ${args.join(" ")} failed (exit ${status}):\n${detail}`);
  }
  return { status, stdout, stderr };
}

function ensureQueues(accountId: string, dryRun: boolean): void {
  console.log("==> Ensuring Cloudflare Queues (US jurisdiction)");
  const queryArgs = ["queues", "list", ...REQUIRED_QUEUES.flatMap((q) => ["--name", q.name])];
  const listed = runCf(queryArgs, { accountId });
  const parsed = parseCfJsonOutput(listed.stdout);
  const existing = new Set<string>();
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === "object" && "queue_name" in item && typeof item.queue_name === "string") {
        existing.add(item.queue_name);
      }
    }
  }

  for (const queue of REQUIRED_QUEUES) {
    if (existing.has(queue.name)) {
      console.log(`  OK: queue ${queue.name} already exists`);
      continue;
    }
    if (dryRun) {
      console.log(`  [dry-run] would create queue ${queue.name} (jurisdiction: ${queue.jurisdiction})`);
      continue;
    }
    runCf(["queues", "create", "--queue-name", queue.name, "--jurisdiction", queue.jurisdiction], {
      accountId,
    });
    console.log(`  OK: created queue ${queue.name} (jurisdiction: ${queue.jurisdiction})`);
  }
}

function listExistingSecretNames(workerName: string, accountId: string): ReadonlySet<string> | null {
  const res = runCf(["workers", "secrets", "list", "--worker", workerName], {
    accountId,
    allowError: true,
  });
  if (res.status !== 0) {
    const combined = `${res.stderr}\n${res.stdout}`;
    if (combined.includes("10007") || combined.includes("does not exist")) {
      return null;
    }
    throw new Error(`Failed to list secrets for ${workerName} (exit ${res.status}):\n${combined.trim()}`);
  }
  const parsed = parseCfJsonOutput(res.stdout);
  const names = new Set<string>();
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === "object" && "name" in item && typeof item.name === "string") {
        names.add(item.name);
      }
    }
  }
  return names;
}

function generateEphemeralTestKey(): string {
  return `test-ephemeral-${randomBytes(32).toString("hex")}`;
}

/**
 * New values for shared secrets that some Worker lacks, or for all of them on a rotation. Cloudflare never gives a secret
 * back, so one that is already on a Worker cannot be copied to another. `held` lists what each Worker has now.
 */
export function newSharedSecrets(
  targets: readonly DeployTarget[],
  held: ReadonlyMap<string, ReadonlySet<string> | null>,
  rotate: boolean,
  make: () => string = generateEphemeralTestKey,
): ReadonlyMap<string, string> {
  const fresh = new Map<string, string>();
  for (const { workerName, secrets } of targets) {
    for (const { name, shared } of secrets) {
      if (shared && !fresh.has(name) && (rotate || !held.get(workerName)?.has(name))) fresh.set(name, make());
    }
  }
  return fresh;
}

/**
 * Where to remove each renewed secret before any Worker gets its new value: the last Worker that lists it. That one stays
 * without it until every other has the new value, so a deploy that stops half way leaves a gap for `newSharedSecrets` to
 * see, and the next deploy renews it everywhere. Two values that differ could not be told from two that match.
 */
export function sharedSecretsToClear(
  targets: readonly DeployTarget[],
  held: ReadonlyMap<string, ReadonlySet<string> | null>,
  renewed: ReadonlySet<string>,
): readonly { readonly workerName: string; readonly name: string }[] {
  return [...renewed].flatMap((name) => {
    const last = targets.findLast(({ secrets }) => secrets.some((secret) => secret.shared && secret.name === name));
    return last !== undefined && held.get(last.workerName)?.has(name) ? [{ workerName: last.workerName, name }] : [];
  });
}

/** Refuses a secret from the environment that its Worker would ignore. */
export function checkSecretLengths(env: Readonly<Record<string, string | undefined>>): void {
  for (const { name, minLength = 0, shape } of DEPLOY_ORDER.flatMap(({ secrets }) => secrets)) {
    const value = env[name]?.trim() ?? "";
    if (value !== "" && value.length < minLength) throw new Error(`${name} must be at least ${minLength} characters.`);
    if (value !== "" && shape !== undefined && !shape.test(value)) throw new Error(`${name} is not in the form its Worker reads. See apps/clients/src/env.ts.`);
  }
}

export interface PasskeySite {
  readonly rpId: string;
  readonly origin: string;
  readonly devCodes: string;
  /** Where the web Worker is served. */
  readonly domains: readonly string[];
}

/** Refuses to deploy accounts whose passkeys would not work on the site, or that would hand out sign-in codes. */
export function checkPasskeySite({ rpId, origin, devCodes, domains }: PasskeySite): void {
  const fix = "Set PASSKEY_RP_ID and PASSKEY_ORIGIN in apps/accounts/passkey-site.ts to the site's domain.";
  const host = domains.find((domain) => origin === `https://${domain}`);
  if (host === undefined) throw new Error(`PASSKEY_ORIGIN ${origin} is not where the web Worker is served. ${fix}`);
  if (host !== rpId && !host.endsWith(`.${rpId}`)) throw new Error(`PASSKEY_RP_ID ${rpId} does not cover ${host}. ${fix}`);
  if (devCodes.trim() !== "") throw new Error("ACCOUNTS_ALLOW_DEV_OTP must be blank in a deployed build.");
}

/** Refuses tokens made out to an address where the gateway is not served, which it would then refuse itself. */
export function checkApiOrigin(settings: readonly (string | undefined)[], domains: readonly string[]): void {
  const [api] = settings;
  if (settings.some((named) => named !== api) || !domains.some((domain) => api === `https://${domain}`)) {
    throw new Error(`API_ORIGIN ${api} is not where the gateway is served. Set it in apps/accounts/passkey-site.ts to one of its domains in apps/gateway/cloudflare.config.ts.`);
  }
}

interface BuiltConfig {
  readonly name: string;
  readonly env?: Readonly<Record<string, { readonly value?: string; readonly worker?: string }>>;
  readonly domains?: readonly string[];
}

/** Refuses an order that uploads a Worker before one it binds, which fails on an account that has neither. */
export function checkDeployOrder(configs: readonly BuiltConfig[]): void {
  const deployed = new Set<string>();
  for (const { name, env = {} } of configs) {
    deployed.add(name);
    const early = Object.values(env).find(({ worker }) => worker !== undefined && !deployed.has(worker));
    if (early) throw new Error(`${name} binds ${early.worker}, so ${early.worker} must come before it in DEPLOY_ORDER.`);
  }
}

/**
 * Refuses to close the gateway's public door while a web version that is serving visitors still calls it: every search
 * would fail from the gateway's upload until the web Worker's. `versions` are Cloudflare's own records of those versions.
 */
export function checkInternalDoor(versions: readonly unknown[]): void {
  for (const version of versions) {
    const { bindings } = version as { readonly bindings?: readonly Readonly<Record<string, unknown>>[] };
    if (!Array.isArray(bindings)) throw new Error("Cloudflare's record of the live open-gbr-web version has no bindings to check.");
    if (bindings.some(({ service, entrypoint }) => service === "open-gbr-gateway" && entrypoint !== "InternalGatewayEntrypoint")) {
      throw new Error(
        "The live open-gbr-web still calls the gateway's public door, which this release closes. " +
          'First deploy the commit titled "the web Worker reaches the gateway by its own entrypoint", then this one.',
      );
    }
  }
}

/** The versions of a Worker that are taking traffic, or none when it was never deployed. */
function readLiveVersions(workerName: string, accountId: string): readonly unknown[] {
  const listed = runCf(["workers", "deployments", "list", "--worker", workerName], { accountId, allowError: true });
  if (listed.status !== 0) {
    const detail = `${listed.stderr}\n${listed.stdout}`;
    if (detail.includes("10007") || detail.includes("does not exist")) return [];
    throw new Error(`Failed to list deployments of ${workerName} (exit ${listed.status}):\n${detail.trim()}`);
  }
  const { deployments } = parseCfJsonOutput(listed.stdout) as {
    readonly deployments: readonly { readonly versions: readonly { readonly version_id: string }[] }[];
  };
  return (deployments[0]?.versions ?? []).map(({ version_id }) =>
    parseCfJsonOutput(runCf(["workers", "versions", "get", version_id, "--worker", workerName], { accountId }).stdout),
  );
}

const readBuiltConfig = (appDir: string): BuiltConfig =>
  JSON.parse(readFileSync(readBuiltWorkerInfo(appDir, ROOT).configPath, "utf8")) as BuiltConfig;

function readPasskeySite(): PasskeySite {
  const { env = {} } = readBuiltConfig("apps/accounts");
  const clients = readBuiltConfig("apps/clients").env ?? {};
  return {
    rpId: env.PASSKEY_RP_ID?.value ?? "",
    origin: env.PASSKEY_ORIGIN?.value ?? "",
    devCodes: [env, clients].map(({ ACCOUNTS_ALLOW_DEV_OTP: flag }) => flag?.value ?? "").join(""),
    domains: readBuiltConfig("apps/web").domains ?? [],
  };
}

/** Status line for an optional secret not supplied in the deploy environment. */
export function formatOptionalSecretStatus(
  spec: Pick<DeployTarget["secrets"][number], "name" | "missingNote" | "unsetLabel">,
  workerName: string,
  alreadySet: boolean,
): string {
  if (alreadySet) return `  OK: optional secret ${spec.name} on ${workerName} (kept existing)`;
  if (spec.missingNote !== undefined) {
    return `  WARN: optional secret ${spec.name} on ${workerName} is unset — ${spec.missingNote}`;
  }
  return `  OK: optional secret ${spec.name} on ${workerName} (unset; ${spec.unsetLabel ?? "fixture mode"})`;
}

function ensureWorkerSecrets(
  target: DeployTarget,
  accountId: string,
  options: {
    readonly dryRun: boolean;
    readonly rotateSecrets: boolean;
    readonly sharedSecrets: ReadonlyMap<string, string>;
  },
): void {
  if (target.secrets.length === 0) return;

  const existing = listExistingSecretNames(target.workerName, accountId);

  for (const spec of target.secrets) {
    const envOverride = process.env[spec.name]?.trim() ?? "";
    const alreadySet = existing?.has(spec.name) ?? false;

    if (spec.optional && envOverride.length === 0) {
      const line = formatOptionalSecretStatus(spec, target.workerName, alreadySet);
      if (!alreadySet && spec.missingNote !== undefined) console.warn(line);
      else console.log(line);
      continue;
    }

    const shared = options.sharedSecrets.get(spec.name);
    if (alreadySet && !options.rotateSecrets && envOverride.length === 0 && shared === undefined) {
      console.log(`  OK: secret ${spec.name} already bound on ${target.workerName} (pass --rotate-secrets to rotate)`);
      continue;
    }

    const sourceLabel = envOverride.length > 0 ? "runtime env" : "ephemeral test-only key";
    if (options.dryRun) {
      console.log(`  [dry-run] would bind secret ${spec.name} on ${target.workerName} (${sourceLabel})`);
      continue;
    }

    const value = envOverride.length > 0 ? envOverride : (shared ?? (spec.make ?? generateEphemeralTestKey)());
    runCf(
      ["workers", "secrets", "update", spec.name, "--worker", target.workerName, "--type", "secret_text"],
      { accountId, stdin: value },
    );
    console.log(`  OK: bound secret ${spec.name} on ${target.workerName} (${sourceLabel})`);
  }
}

/** Builds every Worker and refuses what would fail or strand passengers, before Cloudflare is asked to change anything. */
function buildAndCheck(): void {
  checkSecretLengths(process.env);
  console.log(`==> Building all ${DEPLOY_ORDER.length} Workers via cf build (preflight)`);
  const appDirs = DEPLOY_ORDER.map((t) => t.appDir);
  buildAllWorkers(appDirs, ROOT);
  console.log(`  OK: built ${appDirs.length}/${appDirs.length} Workers (zero wrangler)`);
  checkDeployOrder(appDirs.map(readBuiltConfig));
  const site = readPasskeySite();
  checkPasskeySite(site);
  console.log(`  OK: passkeys are for ${site.origin}`);
  const [gateway, clients] = [readBuiltConfig("apps/gateway"), readBuiltConfig("apps/clients")];
  checkApiOrigin([gateway.env?.API_ORIGIN?.value, clients.env?.API_ORIGIN?.value], gateway.domains ?? []);
}

function deployWorkers(accountId: string, options: DeployOptions): void {
  console.log(`==> Deploying ${DEPLOY_ORDER.length} Workers in topological order via GA cf deploy`);
  const sharing = DEPLOY_ORDER.filter(({ secrets }) => secrets.some(({ shared }) => shared));
  const held = new Map(sharing.map(({ workerName }) => [workerName, listExistingSecretNames(workerName, accountId)]));
  const sharedSecrets = newSharedSecrets(sharing, held, options.rotateSecrets);
  const given = sharing.flatMap(({ secrets }) => secrets).filter((secret) => secret.shared && (process.env[secret.name]?.trim() ?? "") !== "");
  const renewed = new Set([...sharedSecrets.keys(), ...given.map((secret) => secret.name)]);
  for (const { workerName, name } of sharedSecretsToClear(sharing, held, renewed)) {
    if (!options.dryRun) runCf(["workers", "secrets", "delete", name, "--worker", workerName, "--force"], { accountId });
    console.log(`  ${options.dryRun ? "[dry-run] would clear" : "OK: cleared"} secret ${name} on ${workerName} until every other Worker has the new one`);
  }
  for (const target of DEPLOY_ORDER) {
    const appDir = resolve(ROOT, target.appDir);
    const args = options.dryRun
      ? ["deploy", "--prebuilt", "--dry-run"]
      : ["deploy", "--prebuilt", "--force"];
    runCf(args, { cwd: appDir, accountId });
    console.log(
      options.dryRun
        ? `  [dry-run] validated ${target.workerName} (${target.appDir})`
        : `  OK: deployed ${target.workerName} (${target.appDir})`,
    );
    ensureWorkerSecrets(target, accountId, {
      dryRun: options.dryRun,
      rotateSecrets: options.rotateSecrets,
      sharedSecrets,
    });
  }
}

async function waitForPublicDnsA(domain: string, maxAttempts = 18, delayMs = 5_000): Promise<string> {
  const resolver = new Resolver();
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const addresses = await resolver.resolve4(domain);
      const first = addresses[0];
      if (first) return first;
    } catch (err) {
      lastError = err;
    }
    if (attempt < maxAttempts) {
      console.log(`  Waiting for public DNS A record for ${domain} (attempt ${attempt}/${maxAttempts})...`);
      await Bun.sleep(delayMs);
    }
  }
  throw new Error(
    `Public DNS A record for ${domain} not found after ${maxAttempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function httpsRequestViaIp(
  urlStr: string,
  ip: string,
  init?: RequestInit,
): Promise<Response> {
  const parsed = new URL(urlStr);
  const method = init?.method ?? "GET";
  const reqHeaders: Record<string, string> = {};
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => {
      reqHeaders[key] = value;
    });
  }
  const bodyBuf = typeof init?.body === "string" ? Buffer.from(init.body, "utf8") : undefined;
  if (bodyBuf !== undefined && !reqHeaders["content-length"]) {
    reqHeaders["content-length"] = String(bodyBuf.byteLength);
  }

  return new Promise<Response>((resolvePromise, rejectPromise) => {
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        servername: parsed.hostname,
        lookup: (_host, opts, cb) => {
          const all = typeof opts === "object" && opts !== null && "all" in opts && Boolean(opts.all);
          if (all) {
            (cb as (err: null, list: readonly { address: string; family: number }[]) => void)(null, [
              { address: ip, family: 4 },
            ]);
          } else {
            (cb as (err: null, address: string, family: number) => void)(null, ip, 4);
          }
        },
        headers: reqHeaders,
        ...(init?.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const outHeaders = new Headers();
          for (const [key, val] of Object.entries(res.headers)) {
            if (val === undefined) continue;
            if (Array.isArray(val)) {
              for (const item of val) outHeaders.append(key, item);
            } else {
              outHeaders.set(key, val);
            }
          }
          const status = res.statusCode ?? 500;
          const payload =
            status === 204 || status === 205 || status === 304 || method === "HEAD"
              ? null
              : Buffer.concat(chunks);
          resolvePromise(
            new Response(payload, {
              status,
              statusText: res.statusMessage ?? "",
              headers: outHeaders,
            }),
          );
        });
        res.on("error", rejectPromise);
      },
    );
    req.on("error", rejectPromise);
    if (bodyBuf !== undefined) req.write(bodyBuf);
    req.end();
  });
}

async function createSmokeFetch(domain: string): Promise<(path: string, init?: RequestInit) => Promise<Response>> {
  const baseUrl = `https://${domain}`;
  // Query authoritative public DNS (1.1.1.1 / 8.8.8.8) first so a brand-new custom domain
  // never poisons the local OS resolver's negative NXDOMAIN cache before propagation completes.
  const resolvedIp = await waitForPublicDnsA(domain);
  let useIpFallback = false;

  const probe = async (path: string, init?: RequestInit): Promise<Response> => {
    const url = `${baseUrl}${path}`;
    if (useIpFallback) {
      return httpsRequestViaIp(url, resolvedIp, init);
    }
    try {
      return await fetch(url, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("ENOTFOUND") || msg.includes("EAI_AGAIN") || msg.includes("Unable to connect")) {
        useIpFallback = true;
        console.log(
          `  Note: local OS DNS cache did not yet resolve ${domain}; verifying over full TLS SNI via ${resolvedIp}`,
        );
        return httpsRequestViaIp(url, resolvedIp, init);
      }
      throw err;
    }
  };

  // Poll until edge TLS certificate & Worker routing respond cleanly (non-52x/530).
  let lastError: unknown;
  const maxAttempts = 18;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await probe("/healthz", { headers: { accept: "application/json" } });
      if (res.status !== 522 && res.status !== 525 && res.status !== 526 && res.status !== 530) {
        return probe;
      }
      lastError = new Error(`Transient edge status ${res.status} from ${baseUrl}/healthz`);
    } catch (err) {
      lastError = err;
    }
    if (attempt < maxAttempts) {
      console.log(`  Waiting for edge TLS/routing on ${baseUrl}/healthz (attempt ${attempt}/${maxAttempts})...`);
      await Bun.sleep(5_000);
    }
  }
  throw new Error(
    `Failed to reach ${baseUrl}/healthz after ${maxAttempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

type SmokeFetch = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * The social image and one hashed asset the page names must be served as themselves. Files new in
 * a deploy can answer 404 HTML for a while, so each attempt re-reads the page and asks again.
 */
export async function checkStaticFiles(
  smokeFetch: SmokeFetch,
  { attempts = 36, delayMs = 5_000 }: { readonly attempts?: number; readonly delayMs?: number } = {},
): Promise<void> {
  const get = (path: string) => smokeFetch(path, { signal: AbortSignal.timeout(10_000) });
  const expectFile = async (path: string, type: string): Promise<void> => {
    const res = await get(path);
    const contentType = res.headers.get("content-type") ?? "";
    await res.arrayBuffer();
    if (res.status !== 200 || !contentType.includes(type)) {
      throw new Error(`GET ${path} expected 200 ${type}, got ${res.status} ${contentType}`);
    }
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      await expectFile("/og-image.png", "image/png");
      const page = await (await get("/")).text();
      const asset = /\/assets\/[\w.-]+\.(?:js|css)\b/.exec(page)?.[0];
      if (!asset) throw new Error("GET / names no /assets/* script or stylesheet");
      await expectFile(asset, asset.endsWith(".css") ? "text/css" : "javascript");
      console.log(`  OK: GET /og-image.png -> 200 image/png, GET ${asset} -> 200`);
      return;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (attempt >= attempts) throw new Error(`Static files not served after ${attempts} attempts: ${reason}`, { cause: err });
      console.log(`  Waiting for static files (attempt ${attempt}/${attempts}): ${reason}`);
      await Bun.sleep(delayMs);
    }
  }
}

export async function runLiveSmoke(domain: string): Promise<void> {
  const baseUrl = `https://${domain}`;
  console.log(`==> Live HTTPS smoke verification against ${baseUrl}`);
  const smokeFetch = await createSmokeFetch(domain);

  // 1. /healthz + security headers
  const healthRes = await smokeFetch("/healthz", {
    headers: { accept: "application/json" },
  });
  if (healthRes.status !== 200) {
    throw new Error(`GET /healthz expected 200, got ${healthRes.status}`);
  }
  const health = (await healthRes.json()) as Record<string, unknown>;
  if (health.ok !== true || health.service !== "open-gbr-web" || health.gatewayBound !== true) {
    throw new Error(`Unexpected /healthz payload: ${JSON.stringify(health)}`);
  }
  if (healthRes.headers.get("x-content-type-options") !== "nosniff") {
    throw new Error("Missing x-content-type-options: nosniff header on /healthz");
  }
  console.log("  OK: GET /healthz -> 200 (gatewayBound=true, security headers present)");

  // 2. GET / SSR HTML
  const homeRes = await smokeFetch("/", { headers: { accept: "text/html" } });
  if (homeRes.status !== 200) {
    throw new Error(`GET / expected 200, got ${homeRes.status}`);
  }
  const html = await homeRes.text();
  if (!html.includes("Open GBR")) {
    throw new Error("GET / HTML does not contain expected Open GBR SSR shell");
  }
  console.log(`  OK: GET / -> 200 text/html (${html.length} chars)`);
  await checkStaticFiles(smokeFetch);

  // 3. Live WEB -> GATEWAY -> JOURNEY Cardiff <-> Paddington Condition 14 split-finder
  const journeyRes = await smokeFetch(
    "/api/journeys?corridor=cdf-pad&band=anytime&date=2027-01-12",
    { headers: { accept: "application/json" } },
  );
  if (journeyRes.status !== 200) {
    throw new Error(`GET /api/journeys expected 200, got ${journeyRes.status}`);
  }
  const journeySource = journeyRes.headers.get("x-open-gbr-source");
  if (journeySource !== "gateway-live") {
    throw new Error(`Expected x-open-gbr-source=gateway-live, got ${JSON.stringify(journeySource)}`);
  }
  const journeyBody = (await journeyRes.json()) as {
    readonly source?: string;
    readonly gatewayBound?: boolean;
    readonly data?: {
      readonly journeys?: readonly {
        readonly splitTicket?: {
          readonly throughPence?: number;
          readonly splitPence?: number;
          readonly savingsPence?: number;
          readonly bookingFeePence?: number;
          readonly splitStations?: readonly string[];
        };
      }[];
    };
  };
  const split = journeyBody.data?.journeys?.[0]?.splitTicket;
  if (
    journeyBody.source !== "gateway-live" ||
    journeyBody.gatewayBound !== true ||
    split?.throughPence !== 14950 ||
    split?.splitPence !== 12910 ||
    split?.savingsPence !== 2040 ||
    split?.bookingFeePence !== 0 ||
    split?.splitStations?.[0] !== "SWI"
  ) {
    throw new Error(`Unexpected live split-ticket payload: ${JSON.stringify(journeyBody)}`);
  }
  console.log(
    "  OK: WEB -> GATEWAY -> JOURNEY split-finder live (£149.50 -> £129.10 via SWI, saves £20.40, £0 fee)",
  );

  // 4. Live WEB -> GATEWAY -> DARWIN Delay Repay board
  const darwinRes = await smokeFetch(
    "/api/stations/PAD/delay-repay?fare_pence=4101&scheme=dr30",
    { headers: { accept: "application/json" } },
  );
  if (darwinRes.status !== 200 || darwinRes.headers.get("x-open-gbr-source") !== "gateway-live") {
    throw new Error(
      `GET /api/stations/PAD/delay-repay expected 200 gateway-live, got ${darwinRes.status} (${darwinRes.headers.get("x-open-gbr-source")})`,
    );
  }
  console.log("  OK: WEB -> GATEWAY -> DARWIN live Delay Repay board (200 gateway-live)");

  // 5. Fail-closed Mandate refusal on POST /api/tickets/issue
  const refusedRes = await smokeFetch("/api/tickets/issue", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/problem+json" },
    body: JSON.stringify({ from: "PAD", to: "CDF", farePence: 12910 }),
  });
  if (
    refusedRes.status !== 403 ||
    !(refusedRes.headers.get("content-type") ?? "").includes("application/problem+json") ||
    refusedRes.headers.get("x-open-gbr-source") !== "gateway-live"
  ) {
    throw new Error(
      `POST /api/tickets/issue without Mandate expected 403 problem+json gateway-live, got ${refusedRes.status}`,
    );
  }
  console.log("  OK: POST /api/tickets/issue without Mandate failed closed (403 problem+json)");

  // 6. Live WEB -> GATEWAY -> ACCOUNTS, up to the passkey challenge a device would sign
  const accountRes = await smokeFetch("/api/account", { headers: { accept: "application/json" } });
  const account = (await accountRes.json()) as { readonly account?: unknown };
  if (accountRes.status !== 200 || account.account !== null) {
    throw new Error(`GET /api/account signed out expected 200 { account: null }, got ${accountRes.status}`);
  }
  const passkeyRes = await smokeFetch("/api/auth/passkey/start", { method: "POST", headers: { origin: baseUrl } });
  const passkey = (await passkeyRes.json()) as { readonly data?: { readonly rpId?: string } };
  const rpId = passkey.data?.rpId ?? "";
  if (passkeyRes.status !== 200 || (domain !== rpId && !domain.endsWith(`.${rpId}`))) {
    throw new Error(`POST /api/auth/passkey/start expected 200 for ${domain}, got ${passkeyRes.status} for ${JSON.stringify(rpId)}`);
  }
  console.log(`  OK: WEB -> GATEWAY -> ACCOUNTS live (passkey sign-in for ${rpId})`);

  // 7. Streamable HTTP /mcp via WEB -> GATEWAY -> JOURNEY
  const initRes = await smokeFetch("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "open-gbr-smoke", version: "1.0.0" },
      },
    }),
  });
  if (initRes.status !== 200) {
    throw new Error(`POST /mcp initialize expected 200, got ${initRes.status}`);
  }
  const sessionId = initRes.headers.get("mcp-session-id");
  if (!sessionId) {
    throw new Error("POST /mcp initialize missing mcp-session-id header");
  }

  const callRes = await smokeFetch("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-session-id": sessionId,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "rail_search_split_tickets",
        arguments: { from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "08:00", limit: 1 },
      },
    }),
  });
  if (callRes.status !== 200) {
    throw new Error(`POST /mcp tools/call expected 200, got ${callRes.status}`);
  }
  const callBody = (await callRes.json()) as {
    readonly result?: {
      readonly isError?: boolean;
      readonly structuredContent?: {
        readonly source?: string;
        readonly throughPence?: number;
        readonly totalPence?: number;
        readonly savingsPence?: number;
      };
    };
  };
  const sc = callBody.result?.structuredContent;
  if (
    callBody.result?.isError !== false ||
    sc?.source !== "open-gbr-journey" ||
    sc?.throughPence !== 14950 ||
    sc?.totalPence !== 12910 ||
    sc?.savingsPence !== 2040
  ) {
    throw new Error(`Unexpected /mcp rail_search_split_tickets response: ${JSON.stringify(callBody)}`);
  }

  const delRes = await smokeFetch("/mcp", {
    method: "DELETE",
    headers: { "mcp-session-id": sessionId },
  });
  if (delRes.status !== 204) {
    throw new Error(`DELETE /mcp expected 204, got ${delRes.status}`);
  }
  console.log("  OK: POST/DELETE /mcp Streamable HTTP live (rail_search_split_tickets verified)");
}

function printUsage(): void {
  console.log(`Usage: CLOUDFLARE_ACCOUNT_ID=<32-hex-id> bun scripts/deploy.ts [options]

Deploys all ${DEPLOY_ORDER.length} Open GBR Cloudflare Workers in topological order using the GA cf CLI
(zero wrangler, zero committed account IDs or secrets). Needs a running Docker daemon for the live
engine's image.

Options:
  --dry-run          Build and validate every cf deploy step without mutating Cloudflare
  --rotate-secrets   Regenerate and overwrite ephemeral test-only signing secrets
  --skip-smoke       Skip post-deploy HTTPS smoke checks
  --smoke-only       Run HTTPS smoke checks only (does not require CLOUDFLARE_ACCOUNT_ID)
  --domain <host>    Target hostname for smoke verification (default: ${DEFAULT_DOMAIN})
  -h, --help         Show this help text`);
}

async function main(): Promise<void> {
  const options = parseDeployArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  if (options.smokeOnly) {
    await runLiveSmoke(options.domain);
    return;
  }

  const accountId = validateAccountId(process.env.CLOUDFLARE_ACCOUNT_ID);
  checkInternalDoor(readLiveVersions("open-gbr-web", accountId));
  console.log("  OK: the live web Worker does not use the gateway's public door");
  buildAndCheck();
  ensureQueues(accountId, options.dryRun);
  deployWorkers(accountId, options);

  if (!options.dryRun && !options.skipSmoke) {
    await runLiveSmoke(options.domain);
  }
  console.log(options.dryRun ? "DRY RUN COMPLETE" : `DEPLOY & SMOKE VERIFIED: https://${options.domain}`);
}

if (import.meta.main) {
  await main().catch((err: unknown) => {
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
