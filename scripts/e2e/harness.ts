/**
 * In-process multi-Worker `workerd` / `Miniflare` v5 E2E topology harness for Open GBR.
 *
 * Loads real Cloudflare Build Output v1 bundles produced by `cf build` (zero `wrangler`,
 * zero `.wrangler*`, zero `.dev.vars` writes), wires real Cloudflare Service Bindings
 * (`WorkerEntrypoint` RPC + HTTP Fetcher), SQLite Durable Objects, and Queues in one
 * isolated `Miniflare` instance, attaches a fail-closed `599` `outboundService` and a
 * runtime tail guard, and verifies worktree cleanliness on teardown.
 *
 * Also runs E2E test files fail-closed from the CLI:
 *   bun scripts/e2e/harness.ts tests/e2e/topology.e2e.test.ts
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import {
  Miniflare,
  Response as MiniflareResponse,
  type Request as MiniflareRequest,
  type WorkerOptions,
} from "miniflare";
import { buildWorkerApp, CONTAINER_APPS, readBuiltWorkerInfo, type BuiltWorkerInfo } from "../build-workers.ts";
import {
  RUNTIME_TAIL_WORKER,
  runtimeFailures,
  runtimeTailWorker,
  settleTail,
  type ExpectedRuntimeFailures,
  type TailEvent,
} from "./runtime-guard.ts";

export interface TopologyWorkerInput {
  /** Workspace-relative path to the Worker directory (e.g. `"apps/gateway"`). */
  readonly appDir: string;
  /** Plain-text environment variables injected into the Worker's `env` without `.dev.vars`. */
  readonly vars?: Readonly<Record<string, string>>;
  /** Secrets injected into the Worker's `env` without `.dev.vars`. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Queue consumer `maxBatchTimeout` override in seconds (defaults to `0` for immediate E2E flush). */
  readonly queueConsumerMaxBatchTimeout?: number;
}

export type OutboundHandler = (
  request: Request,
) => Response | undefined | Promise<Response | undefined>;

export type TopologyWorkersFactory = (
  origin: string,
  port: number,
) => readonly TopologyWorkerInput[];

export interface StartTopologyOptions {
  readonly workers: readonly TopologyWorkerInput[] | TopologyWorkersFactory;
  readonly repoRoot?: string;
  /** The port to answer on, for a Worker whose settings name its own address. Any free one without it. */
  readonly port?: number;
  /** Hostname used when constructing the `origin` passed to a `workers` factory (defaults to `"localhost"`). */
  readonly originHost?: "localhost" | "127.0.0.1";
  readonly outboundService?: OutboundHandler;
  readonly queueConsumerMaxBatchTimeout?: number;
  readonly expectRuntimeFailures?: ExpectedRuntimeFailures;
  /** Test-only Workers, such as one that holds a service binding to a Worker with no HTTP surface. Reach one by `route`. */
  readonly drivers?: readonly WorkerOptions[];
}

export interface TopologyWorkerHandle {
  readonly name: string;
  readonly appDir: string;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  getDurableObjectNamespace(
    bindingName: string,
  ): ReturnType<Miniflare["getDurableObjectNamespace"]>;
  getQueueProducer(
    bindingName: string,
  ): ReturnType<Miniflare["getQueueProducer"]>;
  getR2Bucket(bindingName: string): ReturnType<Miniflare["getR2Bucket"]>;
}

export interface TopologyHandle {
  readonly url: string;
  readonly miniflare: Miniflare;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  worker(name?: string): TopologyWorkerHandle;
  /** Sends a request to one of `drivers` by its Worker name. */
  route(name: string, input: string, init?: RequestInit): Promise<Response>;
  tailEvents(): readonly TailEvent[];
  waitForTail(
    predicate: (events: readonly TailEvent[]) => boolean,
    timeoutMs?: number,
  ): Promise<readonly TailEvent[]>;
  dispose(): Promise<void>;
}

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
// eslint-disable-next-line no-control-regex
const ANSI_RE = /[\u001b\u009b][[\]()#;?]*[0-9;]*[A-Za-z@-~]|\u001b\].*?\u0007|\u001b[()][A-Za-z0-9]/g;

type BuiltModuleEntry = {
  readonly type: "esm" | "cjs" | "wasm" | "text" | "data" | "json";
  readonly contents: string | Uint8Array<ArrayBuffer>;
};

function toPosix(relPath: string): string {
  return sep === "/" ? relPath : relPath.split(sep).join("/");
}

function collectBundleModules(bundleDir: string): Record<string, BuiltModuleEntry> {
  const modules: Record<string, BuiltModuleEntry> = {};
  const files: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".map") || entry.name === "README.md") continue;
      files.push(full);
    }
  };
  walk(bundleDir);
  files.sort();

  for (const full of files) {
    const rel = toPosix(relative(bundleDir, full));
    const ext = extname(full).toLowerCase();
    if (ext === ".js" || ext === ".mjs") {
      modules[rel] = { type: "esm", contents: readFileSync(full, "utf8") };
    } else if (ext === ".cjs") {
      modules[rel] = { type: "cjs", contents: readFileSync(full, "utf8") };
    } else if (ext === ".wasm") {
      modules[rel] = { type: "wasm", contents: Uint8Array.from(readFileSync(full)) };
    } else if (ext === ".json") {
      modules[rel] = { type: "json", contents: readFileSync(full, "utf8") };
    } else if (ext === ".txt" || ext === ".sql" || ext === ".html" || ext === ".css") {
      modules[rel] = { type: "text", contents: readFileSync(full, "utf8") };
    } else {
      modules[rel] = { type: "data", contents: Uint8Array.from(readFileSync(full)) };
    }
  }

  return modules;
}

const BUILD_INPUT_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".cloudflare",
  ".tanstack",
  "dist",
  "build",
  ".output",
  "coverage",
  "test",
  "scripts",
]);
const BUILD_INPUT_SKIP_FILES = new Set([".DS_Store"]);
const ROOT_BUILD_INPUTS = ["package.json", "bun.lock", "tsconfig.json"] as const;
const CODE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const IMPORT_LOADERS: Readonly<Record<string, "ts" | "tsx" | "js" | "jsx">> = {
  ".ts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".jsx": "jsx",
  ".mjs": "js",
  ".cjs": "js",
};
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"] as const;
const INDEX_EXTS = [".ts", ".tsx", ".js", ".jsx"] as const;
const transpilerCache = new Map<"ts" | "tsx" | "js" | "jsx", Bun.Transpiler>();

interface WorkspacePackageEntry {
  readonly dir: string;
  readonly exports?: unknown;
  readonly main?: unknown;
}

function scanValueImports(file: string, code: string): readonly string[] {
  const loader = IMPORT_LOADERS[extname(file).toLowerCase()];
  if (loader === undefined) return [];
  let transpiler = transpilerCache.get(loader);
  if (transpiler === undefined) {
    transpiler = new Bun.Transpiler({ loader });
    transpilerCache.set(loader, transpiler);
  }
  return transpiler.scanImports(code).map((entry) => entry.path);
}

function loadWorkspacePackages(repoRoot: string): ReadonlyMap<string, WorkspacePackageEntry> {
  const map = new Map<string, WorkspacePackageEntry>();
  for (const parent of ["packages", "apps"]) {
    const base = join(repoRoot, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(base, entry.name);
      const pkgPath = join(dir, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        readonly name?: unknown;
        readonly exports?: unknown;
        readonly main?: unknown;
      };
      if (typeof pkg.name === "string" && pkg.name.length > 0) {
        map.set(pkg.name, { dir, exports: pkg.exports, main: pkg.main });
      }
    }
  }
  return map;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveFileCandidate(base: string): string | undefined {
  if (isFile(base)) return base;
  for (const ext of RESOLVE_EXTS) {
    const candidate = `${base}${ext}`;
    if (isFile(candidate)) return candidate;
  }
  for (const ext of INDEX_EXTS) {
    const candidate = join(base, `index${ext}`);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function resolveWorkspaceImport(
  spec: string,
  workspacePackages: ReadonlyMap<string, WorkspacePackageEntry>,
): string | undefined {
  const parts = spec.split("/");
  const pkgName = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
  const subpath = spec.startsWith("@") ? parts.slice(2).join("/") : parts.slice(1).join("/");
  const entry = workspacePackages.get(pkgName);
  if (entry === undefined) return undefined;

  const exportKey = subpath ? `./${subpath}` : ".";
  let target: string | undefined;
  if (typeof entry.exports === "string" && !subpath) {
    target = entry.exports;
  } else if (entry.exports !== null && typeof entry.exports === "object") {
    const val = (entry.exports as Record<string, unknown>)[exportKey];
    if (typeof val === "string") {
      target = val;
    } else if (val !== null && typeof val === "object") {
      const cond = val as Record<string, unknown>;
      const picked = cond.import ?? cond.default ?? cond.types;
      if (typeof picked === "string") target = picked;
    }
  }
  if (target === undefined && !subpath && typeof entry.main === "string") {
    target = entry.main;
  }
  return target === undefined ? undefined : resolveFileCandidate(resolve(entry.dir, target));
}

function resolveLocalImport(
  spec: string,
  fromFile: string,
  absAppDir: string,
  workspacePackages: ReadonlyMap<string, WorkspacePackageEntry>,
): string | undefined {
  let resolved: string | undefined;
  if (spec.startsWith(".")) {
    resolved = resolveFileCandidate(resolve(dirname(fromFile), spec));
  } else if (spec.startsWith("@/")) {
    resolved = resolveFileCandidate(resolve(absAppDir, "src", spec.slice(2)));
  } else if (spec.startsWith("@open-gbr/")) {
    resolved = resolveWorkspaceImport(spec, workspacePackages);
  }
  if (resolved === undefined || resolved.includes(`${sep}node_modules${sep}`)) return undefined;
  return resolved;
}

function walkAppInputs(dir: string, acc: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (BUILD_INPUT_SKIP_DIRS.has(entry.name) || BUILD_INPUT_SKIP_FILES.has(entry.name)) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkAppInputs(full, acc);
    } else if (entry.isFile()) {
      acc.push(full);
    }
  }
}

/**
 * Returns the repo-relative path of the first Worker input newer than its built
 * `.cloudflare/output` artifacts (`worker.config.json` and `bundle/<mainModule>`),
 * or `undefined` when the build output is up to date.
 */
export function findStaleWorkerSource(
  appDir: string,
  built: BuiltWorkerInfo,
  repoRoot: string = REPO_ROOT,
): string | undefined {
  const mainPath = join(built.bundleDir, built.mainModule);
  const outputMtimeMs = Math.min(statSync(built.configPath).mtimeMs, statSync(mainPath).mtimeMs);
  const absAppDir = resolve(repoRoot, appDir);
  const queue: string[] = [];
  walkAppInputs(absAppDir, queue);
  for (const rootFile of ROOT_BUILD_INPUTS) {
    const full = join(repoRoot, rootFile);
    if (isFile(full)) queue.push(full);
  }

  const workspacePackages = loadWorkspacePackages(repoRoot);
  const visited = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || visited.has(file)) continue;
    visited.add(file);

    let mtimeMs: number;
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (mtimeMs > outputMtimeMs) {
      return toPosix(relative(repoRoot, file));
    }
    if (!CODE_EXT_RE.test(file)) continue;

    let imports: readonly string[];
    try {
      imports = scanValueImports(file, readFileSync(file, "utf8"));
    } catch {
      return toPosix(relative(repoRoot, file));
    }
    for (const spec of imports) {
      const target = resolveLocalImport(spec, file, absAppDir, workspacePackages);
      if (target !== undefined && !visited.has(target)) {
        queue.push(target);
      }
    }
  }
  return undefined;
}

function runWorkerBuild(
  appDir: string,
  repoRoot: string,
  rebuild: (appDir: string, repoRoot: string) => BuiltWorkerInfo,
  reason: string,
): BuiltWorkerInfo {
  try {
    return rebuild(appDir, repoRoot);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to rebuild ${appDir} (${reason}). Run: bun scripts/build-workers.ts ${appDir}\n${detail}`,
      { cause: error },
    );
  }
}

export function ensureBuiltWorker(
  appDir: string,
  repoRoot: string,
  rebuild: (appDir: string, repoRoot: string) => BuiltWorkerInfo = buildWorkerApp,
): BuiltWorkerInfo {
  let built: BuiltWorkerInfo;
  try {
    built = readBuiltWorkerInfo(appDir, repoRoot);
  } catch {
    return runWorkerBuild(appDir, repoRoot, rebuild, "missing .cloudflare/output");
  }
  const stale = findStaleWorkerSource(appDir, built, repoRoot);
  if (stale === undefined) return built;
  process.stderr.write(
    `[e2e] rebuilding ${appDir} (stale: ${stale} is newer than .cloudflare/output)\n`,
  );
  return runWorkerBuild(appDir, repoRoot, rebuild, `stale: ${stale}`);
}

function makeMiniflareOutbound(
  handler: OutboundHandler | undefined,
): (request: MiniflareRequest) => Promise<MiniflareResponse> {
  return async (mfReq) => {
    if (handler !== undefined) {
      const headers = new Headers();
      mfReq.headers.forEach((value, key) => {
        headers.append(key, value);
      });
      const method = mfReq.method;
      const hasBody = method !== "GET" && method !== "HEAD" && mfReq.body !== null;
      const webReq = new Request(mfReq.url, {
        method,
        headers,
        ...(hasBody ? { body: await mfReq.arrayBuffer() } : {}),
      });
      const custom = await handler(webReq);
      if (custom !== undefined) {
        const resHeaders: Record<string, string> = {};
        custom.headers.forEach((value, key) => {
          resHeaders[key] = value;
        });
        const isStream = custom.headers.get("content-type")?.startsWith("text/event-stream") ?? false;
        return new MiniflareResponse(isStream ? (custom.body as never) : await custom.arrayBuffer(), {
          status: custom.status,
          statusText: custom.statusText,
          headers: resHeaders,
        });
      }
    }
    return new MiniflareResponse(
      `Blocked unexpected outbound fetch in workerd E2E topology: ${mfReq.method} ${mfReq.url}`,
      { status: 599 },
    );
  };
}

/** The sidecar Miniflare puts in front of a container. Miniflare starts it but does not download it. */
const CONTAINER_PROXY_IMAGE =
  "cloudflare/proxy-everything:3cb1195@sha256:0ef6716c52430096900b150d84a3302057d6cd2319dae7987128c85d0733e3c8";

function docker(...args: readonly string[]): string {
  const ran = spawnSync("docker", args, { encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`docker ${args[0]} failed: ${(ran.stderr ?? String(ran.error)).trim()}`);
  return ran.stdout.trim();
}

/** Points Miniflare at the Docker daemon the `docker` command uses. */
function localContainerEngine() {
  if (spawnSync("docker", ["image", "inspect", CONTAINER_PROXY_IMAGE]).status !== 0) {
    docker("pull", "--quiet", CONTAINER_PROXY_IMAGE);
  }
  const socketPath =
    process.env.DOCKER_HOST ?? docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  return { localDocker: { socketPath, containerEgressInterceptorImage: CONTAINER_PROXY_IMAGE } };
}

/** Build Output names each Durable Object's container; Miniflare wants the images themselves. */
function resolveContainers(built: BuiltWorkerInfo, workerExports: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(workerExports).map(([name, value]) => {
      const { container, ...rest } = value as { readonly container?: string };
      if (container === undefined) return [name, value];
      const path = join(built.outputDir, "..", "..", "containers", container, "container.config.json");
      const { images } = JSON.parse(readFileSync(path, "utf8")) as {
        readonly images: Record<string, { readonly localReference: string }>;
      };
      const local = Object.entries(images).map(([key, { localReference }]) => ({ name: key, image: localReference }));
      return [name, { ...rest, container: { images: local } }];
    }),
  );
}

function buildWorkerOptionsFromBuildOutput(
  built: BuiltWorkerInfo,
  input: TopologyWorkerInput,
  defaultQueueTimeout: number,
  outboundHandler: (request: MiniflareRequest) => Promise<MiniflareResponse>,
  modules: Record<string, BuiltModuleEntry> = collectBundleModules(built.bundleDir),
): WorkerOptions {
  const rawConfig = JSON.parse(readFileSync(built.configPath, "utf8")) as Record<string, unknown>;
  const workerName = built.workerName;
  if (workerName === RUNTIME_TAIL_WORKER) {
    throw new Error(`Worker name ${JSON.stringify(workerName)} is reserved for the runtime tail`);
  }

  const envMap: Record<string, unknown> = {
    ...(rawConfig.env as Record<string, unknown> | undefined),
  };
  for (const [k, v] of Object.entries(input.vars ?? {})) {
    envMap[k] = { type: "text", value: v };
  }
  for (const [k, v] of Object.entries(input.secrets ?? {})) {
    envMap[k] = { type: "text", value: v };
  }

  const queueTimeout = input.queueConsumerMaxBatchTimeout ?? defaultQueueTimeout;
  const rawTriggers = rawConfig.triggers as ReadonlyArray<Record<string, unknown>> | undefined;
  const triggers = rawTriggers?.map((trigger) =>
    trigger.type === "queue" ? { ...trigger, maxBatchTimeout: queueTimeout } : trigger,
  );

  const existingTails =
    (rawConfig.tailConsumers as ReadonlyArray<Record<string, unknown>> | undefined) ?? [];
  const tailConsumers = [
    ...existingTails,
    { worker: RUNTIME_TAIL_WORKER, props: { worker: workerName } },
  ];

  const config: Record<string, unknown> = {
    ...rawConfig,
    name: workerName,
    env: envMap,
    tailConsumers,
    manifest: {
      mainModule: built.mainModule,
      modules,
    },
  };
  if (triggers !== undefined) {
    config.triggers = triggers;
  }
  if (rawConfig.exports !== undefined) {
    config.exports = resolveContainers(built, rawConfig.exports as Record<string, unknown>);
  }
  if (built.assetsDir !== undefined) {
    const existingAssets = (rawConfig.assets as Record<string, unknown> | undefined) ?? {};
    config.assets = {
      ...existingAssets,
      directory: built.assetsDir,
      hasUserWorker: true,
    };
  }

  return {
    config,
    dev: {
      outboundService: {
        type: "fetcher",
        handler: outboundHandler,
      },
    },
  } as unknown as WorkerOptions;
}

function collectForbiddenLocalArtifacts(
  root: string,
  dir: string,
  into: Map<string, string>,
): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".cloudflare" ||
      entry.name === "dist"
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.name.startsWith(".dev.vars") || entry.name.startsWith(".wrangler")) {
      const rel = relative(root, full);
      const st = statSync(full);
      into.set(`artifact:${rel}`, `${st.isDirectory() ? "dir" : st.size}:${Math.trunc(st.mtimeMs)}`);
      continue;
    }
    if (entry.isDirectory()) {
      collectForbiddenLocalArtifacts(root, full, into);
    }
  }
}

function snapshotWorktreeState(cwd: string): Map<string, string> {
  const state = new Map<string, string>();
  const git = spawnSync("git", ["status", "--porcelain", "-uall"], {
    cwd,
    encoding: "utf8",
  });
  if (git.status === 0) {
    for (const line of git.stdout.split("\n")) {
      if (line.length < 4) continue;
      const status = line.slice(0, 2);
      const rawPath = line.slice(3);
      const targetRel = rawPath.includes(" -> ") ? rawPath.split(" -> ").at(-1)! : rawPath;
      const full = join(cwd, targetRel);
      let fingerprint = "missing";
      if (existsSync(full)) {
        const st = statSync(full);
        fingerprint = `${st.size}:${Math.trunc(st.mtimeMs)}`;
      }
      state.set(`git:${line}`, `${status}:${fingerprint}`);
    }
  }
  collectForbiddenLocalArtifacts(cwd, cwd, state);
  return state;
}

function diffWorktreeState(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const changes: string[] = [];
  for (const [key, val] of after) {
    if (before.get(key) !== val) changes.push(key);
  }
  for (const key of before.keys()) {
    if (!after.has(key)) changes.push(`${key} (removed)`);
  }
  return changes.toSorted();
}

function decodeBody(raw: Buffer, encoding: string | string[] | undefined): Uint8Array<ArrayBuffer> {
  const coding = (Array.isArray(encoding) ? encoding.join(",") : (encoding ?? ""))
    .trim()
    .toLowerCase();
  const decoded =
    coding === "gzip" || coding === "x-gzip"
      ? gunzipSync(raw)
      : coding === "br"
        ? brotliDecompressSync(raw)
        : coding === "deflate"
          ? inflateSync(raw)
          : raw;
  return Uint8Array.from(decoded);
}

async function dispatchHttp(
  baseUrl: string,
  input: string | URL | Request,
  init?: RequestInit,
  routeOverride?: string,
): Promise<Response> {
  const url =
    typeof input === "string"
      ? input.startsWith("http://") || input.startsWith("https://")
        ? input
        : `${baseUrl}${input.startsWith("/") ? "" : "/"}${input}`
      : input instanceof URL
        ? input.toString()
        : input.url;

  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers !== undefined) {
    new Headers(init.headers).forEach((value, key) => {
      mergedHeaders.set(key, value);
    });
  }
  if (routeOverride !== undefined) {
    mergedHeaders.set("MF-Route-Override", routeOverride);
  }

  const rawBody =
    init?.body !== undefined
      ? init.body
      : input instanceof Request && method !== "GET" && method !== "HEAD"
        ? await input.arrayBuffer()
        : undefined;

  const bodyBytes =
    rawBody === undefined || rawBody === null
      ? undefined
      : typeof rawBody === "string"
        ? Buffer.from(rawBody, "utf8")
        : rawBody instanceof ArrayBuffer
          ? Buffer.from(rawBody)
          : ArrayBuffer.isView(rawBody)
            ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
            : Buffer.from(await new Response(rawBody).arrayBuffer());

  if (bodyBytes !== undefined && !mergedHeaders.has("content-length")) {
    mergedHeaders.set("content-length", String(bodyBytes.byteLength));
  }
  mergedHeaders.set("connection", "close");

  const parsedUrl = new URL(url);
  const baseParsed = new URL(baseUrl);
  if (!mergedHeaders.has("host")) {
    mergedHeaders.set("host", parsedUrl.host);
  }
  const reqHeaders: Record<string, string> = {};
  mergedHeaders.forEach((value, key) => {
    reqHeaders[key] = value;
  });

  return new Promise<Response>((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: baseParsed.hostname,
        port: Number(baseParsed.port),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        headers: reqHeaders,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const outHeaders = new Headers();
          for (const [key, val] of Object.entries(res.headers)) {
            if (val === undefined) continue;
            if (key.toLowerCase() === "content-encoding") continue;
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
              : decodeBody(Buffer.concat(chunks), res.headers["content-encoding"]);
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
    if (bodyBytes !== undefined) {
      req.write(bodyBytes);
    }
    req.end();
  });
}

const MAX_PORT_BIND_ATTEMPTS = 10;
const ADDRESS_IN_USE_RE = /\b(ERR_ADDRESS_IN_USE|EADDRINUSE)\b|Address already in use/;

/** True when a Miniflare or socket startup error indicates the requested address is already bound. */
export function isAddressInUseError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { readonly code?: unknown };
    if (code === "ERR_ADDRESS_IN_USE" || code === "EADDRINUSE") return true;
  }
  return error instanceof Error && ADDRESS_IN_USE_RE.test(error.message);
}

/** Retries a port-binding startup step on address-in-use collisions, allocating a fresh port each attempt. */
export async function bindWithPortRetry<T>(
  allocatePort: () => number,
  attempt: (port: number) => Promise<T>,
  maxAttempts = MAX_PORT_BIND_ATTEMPTS,
): Promise<T> {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts must be a positive integer, got ${maxAttempts}`);
  }
  for (let i = 1; i <= maxAttempts; i += 1) {
    const port = allocatePort();
    try {
      return await attempt(port);
    } catch (error) {
      if (!isAddressInUseError(error) || i === maxAttempts) {
        throw error;
      }
    }
  }
  throw new Error("unreachable");
}

/** A port nothing is using, to give `startTopology` when a setting has to name it first. */
export function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  void server.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}

export async function startTopology(options: StartTopologyOptions): Promise<TopologyHandle> {
  const isFactory = typeof options.workers === "function";
  const initialInputs = isFactory
    ? options.workers(`http://${options.originHost ?? "localhost"}:0`, 0)
    : options.workers;
  if (initialInputs.length === 0) {
    throw new Error("startTopology requires at least one Worker input");
  }
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const beforeWorktree = snapshotWorktreeState(repoRoot);
  const outboundHandler = makeMiniflareOutbound(options.outboundService);
  const defaultQueueTimeout = options.queueConsumerMaxBatchTimeout ?? 0;

  // Build and read bundles once up front so port-collision retries perform zero disk or build work.
  const preloaded = initialInputs.map((input) => {
    const built = ensureBuiltWorker(input.appDir, repoRoot);
    return {
      appDir: input.appDir,
      built,
      modules: collectBundleModules(built.bundleDir),
    };
  });
  const preloadedByAppDir = new Map(preloaded.map((entry) => [entry.appDir, entry]));

  const seenNames = new Set<string>();
  for (const { built } of preloaded) {
    if (seenNames.has(built.workerName)) {
      throw new Error(`Duplicate worker name ${JSON.stringify(built.workerName)} in topology`);
    }
    seenNames.add(built.workerName);
  }

  const tailEvents: TailEvent[] = [];
  let lastTailArrival = 0;

  const startAttempt = async (port: number): Promise<{ readonly mf: Miniflare; readonly readyOrigin: string; readonly inputs: readonly TopologyWorkerInput[] }> => {
    const origin = `http://${options.originHost ?? "localhost"}:${port}`;
    const inputs = isFactory ? options.workers(origin, port) : options.workers;
    const workerOptions = inputs.map((input) => {
      const entry = preloadedByAppDir.get(input.appDir);
      if (entry === undefined) {
        throw new Error(`workers factory returned unexpected appDir ${JSON.stringify(input.appDir)}`);
      }
      return buildWorkerOptionsFromBuildOutput(
        entry.built,
        input,
        defaultQueueTimeout,
        outboundHandler,
        entry.modules,
      );
    });

    const mf = new Miniflare({
      port,
      host: "127.0.0.1",
      cf: false,
      enableDevRegistry: false,
      unsafeInspectDurableObjects: true,
      ...(preloaded.some(({ appDir }) => CONTAINER_APPS.includes(appDir))
        ? { containerEngine: localContainerEngine() }
        : {}),
      workers: [
        ...workerOptions,
        ...(options.drivers ?? []),
        runtimeTailWorker((events) => {
          tailEvents.push(...events);
          lastTailArrival = Date.now();
        }),
      ],
    });

    try {
      const readyOrigin = (await mf.ready).origin;
      return { mf, readyOrigin, inputs };
    } catch (err) {
      await mf.dispose().catch(() => undefined);
      throw err;
    }
  };

  const hasExplicitPort = options.port !== undefined && options.port !== 0;
  const { mf, readyOrigin, inputs: activeInputs } =
    isFactory && !hasExplicitPort
      ? await bindWithPortRetry(freePort, startAttempt)
      : await startAttempt(options.port ?? 0);

  const builtWorkers = activeInputs.map((input) => ({
    input,
    built: preloadedByAppDir.get(input.appDir)!.built,
  }));

  const handlesByName = new Map<string, TopologyWorkerHandle>();
  const handles: TopologyWorkerHandle[] = builtWorkers.map(({ input, built }) => {
    const handle: TopologyWorkerHandle = {
      name: built.workerName,
      appDir: input.appDir,
      fetch: (reqInput, init) => dispatchHttp(readyOrigin, reqInput, init, built.workerName),
      getDurableObjectNamespace: (bindingName) =>
        mf.getDurableObjectNamespace(bindingName, built.workerName),
      getQueueProducer: (bindingName: string) =>
        mf.getQueueProducer(bindingName, built.workerName),
      getR2Bucket: (bindingName: string) => mf.getR2Bucket(bindingName, built.workerName),
    };
    handlesByName.set(built.workerName, handle);
    return handle;
  });

  let disposePromise: Promise<void> | undefined;

  return {
    url: readyOrigin,
    miniflare: mf,
    fetch: (reqInput, init) => dispatchHttp(readyOrigin, reqInput, init),
    worker: (name) => {
      if (name === undefined) return handles[0]!;
      const found = handlesByName.get(name);
      if (found === undefined) {
        throw new Error(
          `Unknown worker ${JSON.stringify(name)} in topology (available: ${[...handlesByName.keys()].join(", ")})`,
        );
      }
      return found;
    },
    route: (name, reqInput, init) => dispatchHttp(readyOrigin, reqInput, init, name),
    tailEvents: () => tailEvents,
    waitForTail: async (predicate, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(tailEvents)) {
        if (Date.now() > deadline) {
          throw new Error(
            `waitForTail timed out after ${timeoutMs}ms with ${tailEvents.length} event(s)`,
          );
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
      }
      return tailEvents;
    },
    dispose: () => {
      disposePromise ??= (async () => {
        await settleTail(() => lastTailArrival);
        await mf.dispose();
        const failures = runtimeFailures(tailEvents, options.expectRuntimeFailures);
        if (failures.length > 0) {
          throw new Error(
            `workerd runtime failure(s) during topology execution (${failures.length}):\n  ${failures.join("\n  ")}`,
          );
        }
        const afterWorktree = snapshotWorktreeState(repoRoot);
        const dirty = diffWorktreeState(beforeWorktree, afterWorktree);
        if (dirty.length > 0) {
          throw new Error(
            `Worktree dirtied during topology execution (${dirty.length} change(s)): ${dirty.join(", ")}`,
          );
        }
      })();
      return disposePromise;
    },
  };
}

function parseBunTestCounts(combinedOutput: string): {
  readonly passed: number | null;
  readonly skipped: number;
  readonly todo: number;
  readonly failed: number;
  readonly ran: number | null;
  readonly expectCalls: number;
} {
  const clean = combinedOutput.replace(ANSI_RE, "");
  let passed: number | null = null;
  let skipped = 0;
  let todo = 0;
  let failed = 0;
  let ran: number | null = null;
  let expectCalls = 0;

  for (const line of clean.split(/\r?\n/)) {
    const stat = /^\s*(\d+)\s+(pass|skip|todo|fail)\s*$/.exec(line);
    if (stat !== null) {
      const count = Number(stat[1]);
      const kind = stat[2];
      if (kind === "pass") passed = (passed ?? 0) + count;
      else if (kind === "skip") skipped += count;
      else if (kind === "todo") todo += count;
      else if (kind === "fail") failed += count;
      continue;
    }
    const expectMatch = /^\s*(\d+)\s+expect\(\)\s+calls?\s*$/.exec(line);
    if (expectMatch !== null) {
      expectCalls += Number(expectMatch[1]);
      continue;
    }
    const ranMatch = /^\s*Ran\s+(\d+)\s+tests?\b/.exec(line);
    if (ranMatch !== null) {
      ran = (ran ?? 0) + Number(ranMatch[1]);
    }
  }
  return { passed, skipped, todo, failed, ran, expectCalls };
}

export interface RunE2eResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly passed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly reasons: readonly string[];
}

export async function runE2eFiles(
  files: readonly string[],
  options?: { readonly cwd?: string; readonly testTimeoutMs?: number },
): Promise<RunE2eResult> {
  const cwd = options?.cwd ?? REPO_ROOT;
  const timeoutMs = Math.max(1, Math.trunc(options?.testTimeoutMs ?? 45_000));
  if (files.length === 0) {
    return {
      ok: false,
      exitCode: 1,
      passed: 0,
      skipped: 0,
      failed: 0,
      stdout: "",
      stderr: "",
      reasons: ["0 executed tests: no E2E test files provided"],
    };
  }

  const before = snapshotWorktreeState(cwd);
  const reasons: string[] = [];
  const stdouts: string[] = [];
  const stderrs: string[] = [];
  let totalPassed = 0;
  let totalSkipped = 0;
  let totalFailed = 0;
  let firstNonZero = 0;

  for (const file of files) {
    const target = isAbsolute(file) || file.startsWith("./") ? file : `./${file}`;
    const proc = Bun.spawn([process.execPath, "test", `--timeout=${timeoutMs}`, target], {
      cwd,
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (stdout) stdouts.push(stdout);
    if (stderr) stderrs.push(stderr);
    if (exitCode !== 0 && firstNonZero === 0) firstNonZero = exitCode;

    const counts = parseBunTestCounts(`${stdout}\n${stderr}`);
    totalPassed += counts.passed ?? 0;
    totalSkipped += counts.skipped + counts.todo;
    totalFailed += counts.failed;

    if (exitCode !== 0) {
      reasons.push(`${file}: bun test exited with code ${exitCode}`);
    }
    if (counts.failed > 0) {
      reasons.push(`${file}: ${counts.failed} failed test(s)`);
    }
    if (counts.skipped + counts.todo > 0) {
      reasons.push(`${file}: ${counts.skipped + counts.todo} skipped/todo test(s)`);
    }
    if (counts.passed === null || counts.passed === 0 || counts.ran === 0) {
      reasons.push(`${file}: 0 executed tests passed`);
    } else if (counts.expectCalls === 0) {
      reasons.push(`${file}: 0 executed assertions`);
    }
  }

  const after = snapshotWorktreeState(cwd);
  const dirty = diffWorktreeState(before, after);
  if (dirty.length > 0) {
    reasons.push(`dirty worktree write detected: ${dirty.join(", ")}`);
  }

  const ok = reasons.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : firstNonZero !== 0 ? firstNonZero : 1,
    passed: totalPassed,
    skipped: totalSkipped,
    failed: totalFailed,
    stdout: stdouts.join(""),
    stderr: stderrs.join(""),
    reasons,
  };
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  const result = await runE2eFiles(files);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (!result.ok) {
    for (const reason of result.reasons) {
      console.error(`  FAIL: ${reason}`);
    }
    process.exit(result.exitCode);
  }
}
