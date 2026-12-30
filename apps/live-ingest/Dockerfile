FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS build
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --production --filter ./ --filter @open-gbr/live-ingest
# The Kafka client opens its checksum module at ../dist, and tries a native one that this image leaves out.
RUN bun build apps/live-ingest/engine/main.ts --target=bun --external @node-rs/crc32 --outfile=/out/bin/main.js \
  && mkdir /out/dist \
  && cp node_modules/.bun/@platformatic+wasm-utils@*/node_modules/@platformatic/wasm-utils/dist/native.wasm /out/dist/

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /app
COPY --from=build /out .
USER bun
EXPOSE 8080
# Without --no-install, Bun would fetch a missing package from the registry while serving.
CMD ["bun", "--no-install", "bin/main.js"]
