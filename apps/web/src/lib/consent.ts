/** What another app asks a passenger for, as the consent page sees it. */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { ConsentView } from "../../../clients/src/contract.ts";
import { type Passenger, sameSession, writeAs } from "./account.ts";
import { postApi } from "./api.ts";

export interface ConsentSearch {
  /** The app's whole request, as `/oauth/authorize` packed it. Nothing on the page reads it. */
  readonly request?: string;
}
export const parseConsentSearch = ({ request }: Readonly<Record<string, unknown>>): ConsentSearch =>
  typeof request === "string" ? { request } : {};

/** Named like what the vault holds, so that it goes when the session does. */
export const consentQuery = (request: string) =>
  queryOptions({
    queryKey: ["vault-consent", request],
    queryFn: async () => (await postApi<ConsentView>("/api/oauth/consent", { request })).data,
  });

/** Sends the answer, then leaves for the app, unless the session it was given in is over by then: the tab is the next passenger's. */
export async function decide(client: QueryClient, passenger: Passenger, request: string, allow: boolean): Promise<void> {
  const stillHere = sameSession(client);
  const { to } = await writeAs<{ readonly to: string }>(passenger, "POST", "/api/oauth/decision", { request, allow });
  if (stillHere()) window.location.assign(to);
}
