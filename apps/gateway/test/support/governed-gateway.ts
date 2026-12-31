/** The gateway's own public door with a token check that knows three made-up tokens, for the e2e suite. */
import * as Effect from "effect/Effect";
import { HeraError } from "@sibylline-labs/hera";
import { ClientId } from "../../../clients/src/contract.ts";
import { createPublicFetch } from "../../src/index.ts";
import { refuseEveryToken } from "../../src/public.ts";

export default {
  fetch: createPublicFetch((request) => {
    const token = request.headers.get("authorization");
    if (token === "Bearer good") return Effect.succeed({ clientId: ClientId.make("01JGBR0000000000000000000A") });
    if (token === "Bearer broken") {
      return Effect.fail(new HeraError({ code: "internal_error", httpStatus: 500, publicMessage: "Something broke" }));
    }
    return token === "Bearer throws" ? Effect.die(new Error("a throw nobody expected")) : refuseEveryToken(request);
  }),
};
