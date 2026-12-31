/** What another app asks a passenger for, as the consent page sees it. */
import { queryOptions } from "@tanstack/react-query";
import type { ConsentView } from "../../../clients/src/contract.ts";
import { postApi } from "./api.ts";

export interface ConsentSearch {
  /** The app's whole request, as `/oauth/authorize` packed it. Nothing on the page reads it. */
  readonly request: string;
}
export const parseConsentSearch = ({ request }: Readonly<Record<string, unknown>>): ConsentSearch => ({
  request: typeof request === "string" ? request : "",
});

/** Named like what the vault holds, so that it goes when the session does. */
export const consentQuery = (request: string) =>
  queryOptions({
    queryKey: ["vault-consent", request],
    queryFn: async () => (await postApi<ConsentView>("/api/oauth/consent", { request })).data,
  });

/** Sends the answer, then leaves for the app. The page is on its way out once this resolves. */
export async function decide(request: string, allow: boolean): Promise<void> {
  const { to } = (await postApi<{ readonly to: string }>("/api/oauth/decision", { request, allow })).data;
  window.location.assign(to);
}
