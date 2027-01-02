import { useQuery } from "@tanstack/react-query";
import { signersQuery } from "./account.ts";
import type { SignerKind } from "./mandate-signer.ts";

/** Whether a passkey on the signed-in passenger's account was made for this site, so it can sign here. */
export function useVaultSigner(signedIn: boolean): boolean {
  const { data } = useQuery({ ...signersQuery, enabled: signedIn });
  return signedIn && (data ?? []).some(({ rpId }) => rpId === window.location.hostname);
}

/** Which signer to use for a ticket: the account's passkey when one works here, else a device passkey when the ticket used one from an account. */
export const ticketSigner = (hasVaultPasskey: boolean, purchasedWith: SignerKind): SignerKind =>
  hasVaultPasskey ? "vault" : purchasedWith === "vault" ? "passkey" : purchasedWith;
