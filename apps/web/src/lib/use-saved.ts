import { useQuery } from "@tanstack/react-query";
import { assistProfileQuery, commutesQuery, delayRepayQuery, railcardsQuery } from "./account.ts";
import { londonNow } from "./journey-search.ts";
import { defaultRailcard } from "./saved.ts";
import { useApp } from "../components/AppState.tsx";

/** The passenger's saved Railcards. Nothing is asked while signed out. */
export function useSavedRailcards() {
  const { signedIn } = useApp();
  const query = useQuery({ ...railcardsQuery, enabled: signedIn });
  return {
    ...query,
    /** The Railcard a search starts with, or `null`. Undefined while a signed-in passenger's cards are still on their way. */
    fallback: signedIn ? (query.isError ? null : query.data === undefined ? undefined : defaultRailcard(query.data, londonNow().date)) : null,
  };
}

export function useSavedCommutes() {
  const { signedIn } = useApp();
  return useQuery({ ...commutesQuery, enabled: signedIn });
}

export function useDelayRepayPreference() {
  const { signedIn } = useApp();
  return useQuery({ ...delayRepayQuery, enabled: signedIn });
}

export function useAssistProfile() {
  const { signedIn } = useApp();
  return useQuery({ ...assistProfileQuery, enabled: signedIn });
}
