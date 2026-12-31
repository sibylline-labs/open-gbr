/** Container entry point: one feed source, one picture, one server. */
import { createLiveRail, createReplay, type FrameFeed, type LiveRail } from "@open-gbr/live-rail";
import { ENGINE_PORT, FEED_SECRETS, TIMETABLE_ORIGIN_VAR } from "../src/contract.ts";
import { EngineConfigError, readEngineConfig, type EngineConfig } from "./config.ts";
import { keepConnected } from "./feeds/keep-connected.ts";
import { readTopic } from "./feeds/kafka.ts";
import { keepReference, loadReference } from "./feeds/reference.ts";
import { readNetworkRail } from "./feeds/stomp.ts";
import { httpTimetableStore, keepTimetable } from "./feeds/timetable.ts";
import { createIntake, type Intake } from "./intake.ts";
import { createEngineLogger } from "./log.ts";
import { serveEngine } from "./server.ts";

const TICK_MS = 1_000;
const REPORT_MS = 60_000;

const log = createEngineLogger();

async function connectFeeds({ kafka, networkRail }: EngineConfig & { mode: "live" }, rail: LiveRail, intake: Intake): Promise<void> {
  const take = (feed: FrameFeed, payload: unknown): void => intake.take({ feed, receivedAt: Date.now(), payload });
  // Before the first message, so that every train is placed from the start.
  if (networkRail) await keepReference({ log, load: () => loadReference(networkRail.login), use: rail.setReference });
  // Alongside the feeds: a train is placed without it, and planned as soon as it arrives.
  const timetable = process.env[TIMETABLE_ORIGIN_VAR];
  if (timetable) void keepTimetable({ log, store: httpTimetableStore(timetable), use: rail.setTimetable });
  for (const product of kafka) {
    const { feed } = product;
    void keepConnected({ name: feed, log, connect: (up) => readTopic(product, (payload) => take(feed, payload), up) });
  }
  if (networkRail === null) return;
  if (networkRail.feeds.length > 0) {
    void keepConnected({ name: "network-rail", log, connect: (up) => readNetworkRail({ ...networkRail, isDurable: true }, take, up) });
  }
  // By itself, because the broker drops a connection that asks for a topic the account does not take.
  const shortNotice = { login: networkRail.login, feeds: ["vstp"], isDurable: false } as const;
  void keepConnected({ name: "vstp", log, connect: (up) => readNetworkRail(shortNotice, take, up) });
}

function start(): void {
  const config = readEngineConfig(Object.fromEntries(FEED_SECRETS.map((name) => [name, process.env[name]])));
  const replay = config.mode === "simulated" ? createReplay({ startAt: Date.now() }) : null;
  const rail = createLiveRail({
    mode: config.mode,
    ...(replay && { reference: replay.reference }),
    ...(config.mode === "live" && { required: config.required }),
  });
  const intake = createIntake(rail, log);
  const play = (): void => replay?.advanceTo(Date.now()).forEach(intake.take);
  play();
  if (config.mode === "live") void connectFeeds(config, rail, intake);

  const engine = serveEngine({ rail, log, port: ENGINE_PORT });
  // A snapshot shows the trains as of the last tick, so there has to have been one.
  engine.tick();
  setInterval(() => {
    play();
    engine.tick();
  }, TICK_MS);
  setInterval(intake.report, REPORT_MS);
  log.sync.info("live.started", { mode: config.mode });
}

// Nothing is stored, so there is nothing to finish. As the container's first process it must handle this itself.
const signals: NodeJS.EventEmitter = process;
signals.once("SIGTERM", () => process.exit(0));
try {
  start();
} catch (error) {
  log.sync.error("live.start_failed", error instanceof EngineConfigError ? { variable: error.variable } : { error });
  process.exit(1);
}
