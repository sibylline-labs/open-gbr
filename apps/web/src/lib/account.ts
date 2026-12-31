/** The passenger's account as the page sees it. The session is a cookie that nothing here can read. */
import { base64UrlDecode, base64UrlEncode } from "@sibylline-labs/mandate";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
  Account,
  EmailStarted,
  PasskeyCreation,
  PasskeyRequest,
  PasskeySigner,
  SavedTicket,
  SignInMethods,
  TicketsImported,
} from "../../../accounts/src/contract.ts";
import { ApiError, callApi, postApi } from "./api.ts";

const ES256 = -7;

/** `null` when nobody is signed in. Read again on every return to the page, since another tab may have signed out. */
export const accountQuery = queryOptions({
  queryKey: ["account"],
  staleTime: 0,
  queryFn: async () => (await callApi<{ readonly account: Account | null }>("/api/account")).data.account,
});

/**
 * Asks again who is signed in, after that has changed. What was known goes first, with any read still on its way: a
 * passkey prompt starts one by taking the focus, and it was sent before the change. It never fails, since the change
 * itself worked: the query keeps the failure.
 */
export const sessionChanged = (client: QueryClient): Promise<void> => client.resetQueries({ queryKey: accountQuery.queryKey });

export const signInMethodsQuery = queryOptions({
  queryKey: ["sign-in-methods"],
  queryFn: async () => (await callApi<SignInMethods>("/api/auth/methods")).data,
});

const encode = (bytes: ArrayBuffer): string => base64UrlEncode(new Uint8Array(bytes));

function decode(text: string): Uint8Array<ArrayBuffer> {
  const bytes = base64UrlDecode(text);
  if (bytes === null) throw new Error("The service sent an unreadable challenge");
  return new Uint8Array(bytes);
}

/** Asks the device, and turns its refusals into ones the page has words for. */
async function askDevice(ask: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  if (typeof PublicKeyCredential === "undefined") {
    throw new ApiError(0, "passkey_unsupported", "This browser cannot use passkeys");
  }
  try {
    const credential = await ask();
    if (credential instanceof PublicKeyCredential) return credential;
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "InvalidStateError") throw new ApiError(0, "passkey_held", "This device already has a passkey");
    if (name !== "NotAllowedError" && name !== "AbortError") throw error;
  }
  throw new ApiError(0, "passkey_unused", "No passkey was used");
}

/** `name` is what the device's own list of passkeys calls the account. */
async function makePasskey(creation: PasskeyCreation, name: string) {
  const credential = await askDevice(() =>
    navigator.credentials.create({
      publicKey: {
        rp: { id: creation.rpId, name: "Open GBR" },
        user: { id: decode(creation.userHandle), name, displayName: name },
        challenge: decode(creation.challenge),
        pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
        excludeCredentials: creation.excludeCredentials.map((id) => ({ type: "public-key", id: decode(id) })),
        // Signing in names no account, so the device has to be able to find the passkey by itself.
        authenticatorSelection: { userVerification: "required", residentKey: "required", requireResidentKey: true },
      },
    }),
  );
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    challenge: creation.challenge,
    id: credential.id,
    clientDataJSON: encode(response.clientDataJSON),
    attestationObject: encode(response.attestationObject),
  };
}

export async function signUpWithPasskey(name: string): Promise<void> {
  const { data: creation } = await postApi<PasskeyCreation>("/api/auth/passkey/register/start", {});
  await postApi("/api/auth/passkey/register/finish", await makePasskey(creation, name));
}

export async function signInWithPasskey(): Promise<void> {
  const { data: request } = await postApi<PasskeyRequest>("/api/auth/passkey/start", {});
  const credential = await askDevice(() =>
    navigator.credentials.get({
      publicKey: { rpId: request.rpId, challenge: decode(request.challenge), userVerification: "required" },
    }),
  );
  const response = credential.response as AuthenticatorAssertionResponse;
  await postApi("/api/auth/passkey/verify", {
    challenge: request.challenge,
    id: credential.id,
    clientDataJSON: encode(response.clientDataJSON),
    authenticatorData: encode(response.authenticatorData),
    signature: encode(response.signature),
  });
}

export const startEmail = async (email: string): Promise<EmailStarted> =>
  (await postApi<EmailStarted>("/api/auth/email/start", { email })).data;

export async function verifyEmail(email: string, code: string): Promise<void> {
  try {
    await postApi("/api/auth/email/verify", { email, code });
  } catch (error) {
    // Unlike a passkey's, this refusal can be put right by typing again.
    if (error instanceof ApiError && error.code === "sign_in_refused") throw new ApiError(error.status, "code_refused", error.message);
    throw error;
  }
}

export async function addPasskey(name: string, label: string): Promise<void> {
  const { data: creation } = await postApi<PasskeyCreation>("/api/account/passkeys/start", {});
  const passkey = await makePasskey(creation, name);
  await postApi("/api/account/passkeys/finish", label === "" ? passkey : { ...passkey, label });
}

export const signOut = () => postApi("/api/auth/sign-out", {});

/** The tickets the vault holds. Only a signed-in passenger has any to read. */
export const vaultTicketsQuery = queryOptions({
  queryKey: ["vault-tickets"],
  queryFn: async () => (await callApi<readonly SavedTicket[]>("/api/account/tickets")).data,
});

/** Keeps tickets in the vault. One already there is left as it was, so a repeat adds nothing. */
export const importTickets = async (tickets: readonly SavedTicket[]): Promise<TicketsImported> =>
  (await postApi<TicketsImported>("/api/account/tickets/import", { tickets })).data;

/** The passkeys on the account that can sign here. */
export const fetchSigners = async (): Promise<readonly PasskeySigner[]> =>
  (await callApi<readonly PasskeySigner[]>("/api/account/signers")).data;

export const signersQuery = queryOptions({ queryKey: ["vault-signers"], queryFn: fetchSigners });
