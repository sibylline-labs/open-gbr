import { useQuery } from "@tanstack/react-query";
import { signersQuery } from "./account.ts";

/** Whether a passkey on the signed-in passenger's account was made for this site, so it can sign here. */
export function useVaultSigner(signedIn: boolean): boolean {
  const { data } = useQuery({ ...signersQuery, enabled: signedIn });
  return signedIn && (data ?? []).some(({ rpId }) => rpId === window.location.hostname);
}
