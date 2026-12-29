/** Serves the journey routes on Bun with the seed pack: no Cloudflare account, no feed credentials. */
import { router } from "@sibylline-labs/hera/routes";
import { journeyRoutes } from "./src/routes.ts";

const handle = router(journeyRoutes);
const server = Bun.serve({
  port: Number(process.env["PORT"] ?? 8788),
  fetch: (request) => handle(request),
});
console.log(`open-gbr-journey on ${server.url}v1/journeys/search?from=KGX&to=DHM&date=2027-01-12`);
