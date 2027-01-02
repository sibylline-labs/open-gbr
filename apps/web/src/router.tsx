import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, parseSearchWith, stringifySearchWith } from "@tanstack/react-router";
import { followOtherTabs } from "./lib/account.ts";
import { ApiError } from "./lib/api.ts";
import { routeTree } from "./routeTree.gen.ts";

const FRESH_MS = 60_000;
const MAX_RETRIES = 2;

/** Leaves a train's headcode alone: read as JSON, `1E23` is a number with 24 digits. Plain numbers never get this far. */
function readValue(text: string): unknown {
  const value: unknown = JSON.parse(text);
  if (typeof value === "number") throw new TypeError("not a plain number");
  return value;
}

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: FRESH_MS,
        // A refusal will be refused again. Only an outage is worth another try.
        retry: (failures, error) =>
          failures < MAX_RETRIES && !(error instanceof ApiError && error.status < 500),
      },
    },
  });
  if (typeof window !== "undefined") followOtherTabs(queryClient);
  return createRouter({
    routeTree,
    parseSearch: parseSearchWith(readValue),
    stringifySearch: stringifySearchWith(JSON.stringify, readValue),
    scrollRestoration: true,
    defaultPreload: "intent",
    Wrap: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
