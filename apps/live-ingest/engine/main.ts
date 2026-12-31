/** Container entry point: one feed source, one picture, one server. */
import { createLiveRail, createReplay, type FeedName } from "@open-gbr/live-rail";
import { ENGINE_PORT, FEED_SECRETS } from "../src/contract.ts";
import { EngineConfigError, readEngineConfig, type EngineConfig } from "./config.ts";
import { keepConnected } from "./feeds/keep-connected.ts";
import { readTopic } from "./feeds/kafka.ts";
import { readNetworkRail } from "./feeds/stomp.ts";
import { createIntake, type Intake } from "./intake.ts";
import { createEngineLogger } from "./log.ts";
import { serveEngine } from "./server.ts";

const TICK_MS = 1_000;
const REPORT_MS = 60_000;

const log = createEngineLogger();

function connectFeeds({ kafka, stomp }: EngineConfig & { mode: "live" }, intake: Intake): void {
  const take = (feed: FeedName, payload: unknown): void => intake.take({ feed, receivedAt: Date.now(), payload });
  for (const product of kafka) {
    const { feed } = product;
    void keepConnected({ name: feed, log, connect: (up) => readTopic(product, (payload) => take(feed, payload), up) });
  }
  if (stomp !== null) {
    void keepConnected({ name: "network-rail", log, connect: (up) => readNetworkRail(stomp, take, up) });
  }
}

function start(): void {
  const config = readEngineConfig(Object.fromEntries(FEED_SECRETS.map((name) => [name, process.env[name]])));
  const replay = config.mode === "simulated" ? createReplay({ startAt: Date.now() }) : null;
  const rail = createLiveRail({ mode: config.mode, ...(replay && { reference: replay.reference }) });
  const intake = createIntake(rail, log);
  const play = (): void => replay?.advanceTo(Date.now()).forEach(intake.take);
  play();
  if (config.mode === "live") connectFeeds(config, intake);

  const engine = serveEngine({ rail, log, port: ENGINE_PORT });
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
