/** The passenger's account as the page sees it. The session is a cookie that nothing here can read. */
import { base64UrlDecode, base64UrlEncode } from "@sibylline-labs/mandate";
import { type DataTag, type QueryClient, type QueryKey, notifyManager, queryOptions } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type {
  Account,
  AssistProfile,
  CommuteInput,
  ConsentChange,
  DelayRepayPreference,
  EmailStarted,
  PasskeyCreation,
  PasskeyRequest,
  PasskeySigner,
  RailcardInput,
  SavedCommute,
  SavedRailcard,
  SavedTicket,
  SignInMethods,
  TicketsImported,
} from "../../../accounts/src/contract.ts";
import { PASSENGER_HEADER } from "../../../accounts/src/passenger-header.ts";
import type { ConnectedApp } from "../../../clients/src/contract.ts";
import { ApiError, callApi, postApi } from "./api.ts";

const ES256 = -7;

/** Who a page is showing. Taken when they start something, and kept for every request it takes. */
export interface Passenger {
  readonly userId: Account["userId"];
  /** The browser is signed in as someone else by now, so the page has to show them and say what was refused. */
  readonly onReplaced: (refusal: unknown) => Promise<void>;
  /** They are trying again, so what was refused before is no longer news. */
  readonly onSend: () => void;
}

/** Sends a write in a passenger's name. The service refuses it when the session is no longer theirs. */
export async function writeAs<T>({ userId, onReplaced, onSend }: Passenger, method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  onSend();
  try {
    const { data } = await callApi<T>(path, {
      method,
      headers: { [PASSENGER_HEADER]: userId, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return data;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "passenger_changed") await onReplaced(reason);
    throw reason;
  }
}

const ACCOUNT_KEY = ["account"] as const;
const readAccount = async (init?: RequestInit) => (await callApi<{ readonly account: Account | null }>("/api/account", init)).data.account;

/**
 * Asked before a device prompt, which would be for the passkeys of whoever is signed in by now. Nobody signed in is for
 * the next request to refuse. The write still names its passenger, since the session can change during the prompt too.
 * False once `stillHere` says that the page has moved on by itself: whoever it shows by then has nothing to be told.
 */
export async function stillShown({ userId, onReplaced }: Passenger, stillHere: () => boolean): Promise<boolean> {
  const account = await readAccount();
  if (!stillHere()) return false;
  if (account === null || account.userId === userId) return true;
  const refusal = new ApiError(409, "passenger_changed", "Someone else is signed in now. Nothing was changed");
  await onReplaced(refusal);
  throw refusal;
}

/** Counts the sessions a client has seen end, so a reply can tell whether the one it was asked in is still the one. */
const sessions = new WeakMap<QueryClient, number>();
const sessionListeners = new WeakMap<QueryClient, Set<() => void>>();
const sessionOf = (client: QueryClient): number => sessions.get(client) ?? 0;
const listenersOf = (client: QueryClient): Set<() => void> => {
  let listeners = sessionListeners.get(client);
  if (listeners === undefined) {
    listeners = new Set();
    sessionListeners.set(client, listeners);
  }
  return listeners;
};

/** Counts explicit session handovers separately from focus refetches, so a late 409 is silent after a handover. */
const handovers = new WeakMap<QueryClient, number>();
const handoverOf = (client: QueryClient): number => handovers.get(client) ?? 0;

/** What the vault held belongs to the session that is over: the next one must not be shown it, or a reply still to come. */
const dropVault = (client: QueryClient): void => {
  sessions.set(client, sessionOf(client) + 1);
  client.removeQueries({ predicate: ({ queryKey: [name] }) => typeof name === "string" && name.startsWith("vault-") });
  // Notify through Query's scheduler so useSameSession flushes with accountQuery instead of rendering a torn session.
  notifyManager.schedule(() => {
    for (const listener of listenersOf(client)) listener();
  });
};

/** `null` when nobody is signed in. Read again on every return to the page, since another tab may have signed out. */
export const accountQuery = queryOptions({
  queryKey: ACCOUNT_KEY,
  staleTime: 0,
  queryFn: async ({ client, signal }) => {
    const account = await readAccount({ signal });
    const known = client.getQueryData<Account | null>(ACCOUNT_KEY);
    // A read that a newer one replaced may answer after it, and what it says is about a session already over.
    if (!signal.aborted && known !== undefined && known?.userId !== account?.userId) dropVault(client);
    return account;
  },
});

/** Taken when a request is sent: whether the session it was sent in is still the session. */
export const sameSession = (client: QueryClient) => {
  const asked = sessionOf(client);
  return () => sessionOf(client) === asked;
};

/** Whether the session a component rendered in is still the session. Re-renders whenever `dropVault` ends one. */
export const useSameSession = (client: QueryClient): (() => boolean) => {
  const subscribe = useCallback(
    (listener: () => void) => {
      const listeners = listenersOf(client);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    [client],
  );
  const asked = useSyncExternalStore(
    subscribe,
    () => sessionOf(client),
    () => 0,
  );
  return useCallback(() => sessionOf(client) === asked, [client, asked]);
};

/** Taken when a request is sent: whether no explicit session handover has run since. */
export const sameHandover = (client: QueryClient) => {
  const asked = handoverOf(client);
  return () => handoverOf(client) === asked;
};

/**
 * Taken when a save or removal is sent, and used when its reply arrives: the reply is stored only while the session it
 * was asked in is still the session. One that arrives after sign-out belongs to the passenger who left, and the next one
 * must not be shown it. Says whether the reply was kept.
 */
export const vaultWriter = <T>(client: QueryClient, key: DataTag<QueryKey, T, Error>) => {
  const held = sameSession(client);
  return (data: T): boolean => {
    if (!held()) return false;
    client.setQueryData(key, () => data);
    return true;
  };
};

/**
 * `vaultWriter` for a reply that also has to beat a read of the same thing still on its way, which would land after it and
 * replace it. The read is stopped only while the reply's session is still the session, so a reply that outlived a sign-out
 * never stops the next passenger's own read. Says whether the reply was kept.
 */
export const vaultReplacer = <T>(client: QueryClient, key: DataTag<QueryKey, T, Error>) => {
  const held = sameSession(client);
  return async (data: T): Promise<boolean> => {
    if (!held()) return false;
    await client.cancelQueries({ queryKey: key });
    if (!held()) return false;
    client.setQueryData(key, () => data);
    return true;
  };
};

/**
 * Taken when the first of two requests is sent, and asked before the second, which goes out under whatever session the
 * browser holds by then. It asks the service too, since a tab is not always told what another one did. With no passenger
 * known there is nobody to compare with, so the answer is no.
 */
export const sessionCheck = (client: QueryClient) => {
  const asked = sessionOf(client);
  const passenger = client.getQueryData(accountQuery.queryKey)?.userId;
  return async (): Promise<boolean> => {
    if (passenger === undefined || sessionOf(client) !== asked) return false;
    const account = await readAccount();
    if (sessionOf(client) !== asked) return false;
    if (account?.userId === passenger) return true;
    await sessionChanged(client);
    return false;
  };
};

/**
 * Asks again who is signed in: after a change, on trying again, or when a refusal says the session is over. What was known
 * goes first, with any read still on its way: a passkey prompt starts one by taking the focus, and it was sent before the
 * change. It never fails, since the change itself worked: the query keeps the failure.
 */
export const sessionChanged = (client: QueryClient): Promise<void> => {
  handovers.set(client, handoverOf(client) + 1);
  dropVault(client);
  return client.resetQueries({ queryKey: accountQuery.queryKey });
};

/** The page's line to the other tabs, which share its session cookie. */
let otherTabs: BroadcastChannel | undefined;

/** Ends the session in this tab when another one changes the cookie. Called once, in a browser. */
export const followOtherTabs = (client: QueryClient): void => {
  otherTabs = new BroadcastChannel("open-gbr:session");
  otherTabs.addEventListener("message", () => void sessionChanged(client));
};

/**
 * Waits for a request that changes the session cookie, then tells the other tabs. Only these requests tell them, because
 * being told costs a tab whatever is half typed in it.
 */
async function changingCookie(request: Promise<unknown>): Promise<void> {
  await request;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel reaches this site's own tabs alone
  otherTabs?.postMessage(null);
}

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

/** Goes no further once `stillHere` says that the session it was started in is over: another tab has changed it by then. */
export async function signUpWithPasskey(name: string, stillHere: () => boolean): Promise<boolean> {
  const { data: creation } = await postApi<PasskeyCreation>("/api/auth/passkey/register/start", {});
  if (!stillHere()) return false;
  const passkey = await makePasskey(creation, name);
  if (!stillHere()) return false;
  await changingCookie(postApi("/api/auth/passkey/register/finish", passkey));
  return true;
}

/** Goes no further once `stillHere` says that the session it was started in is over: another tab has changed it by then. */
export async function signInWithPasskey(stillHere: () => boolean): Promise<boolean> {
  const { data: request } = await postApi<PasskeyRequest>("/api/auth/passkey/start", {});
  if (!stillHere()) return false;
  const credential = await askDevice(() =>
    navigator.credentials.get({
      publicKey: { rpId: request.rpId, challenge: decode(request.challenge), userVerification: "required" },
    }),
  );
  if (!stillHere()) return false;
  const response = credential.response as AuthenticatorAssertionResponse;
  await changingCookie(
    postApi("/api/auth/passkey/verify", {
      challenge: request.challenge,
      id: credential.id,
      clientDataJSON: encode(response.clientDataJSON),
      authenticatorData: encode(response.authenticatorData),
      signature: encode(response.signature),
    }),
  );
  return true;
}

export const startEmail = async (email: string): Promise<EmailStarted> =>
  (await postApi<EmailStarted>("/api/auth/email/start", { email })).data;

export async function verifyEmail(email: string, code: string, attempt: string): Promise<void> {
  try {
    await changingCookie(postApi("/api/auth/email/verify", { email, code, attempt }));
  } catch (error) {
    // Unlike a passkey's, this refusal can be put right by typing again.
    if (error instanceof ApiError && error.code === "sign_in_refused") throw new ApiError(error.status, "code_refused", error.message);
    throw error;
  }
}

/** Goes no further once `stillHere` says that the session it was started in is over: the page is the next passenger's by then. */
export async function addPasskey(passenger: Passenger, name: string, label: string, stillHere: () => boolean): Promise<void> {
  const creation = await writeAs<PasskeyCreation>(passenger, "POST", "/api/account/passkeys/start", {});
  if (!stillHere()) return;
  const passkey = await makePasskey(creation, name);
  if (!stillHere()) return;
  await writeAs(passenger, "POST", "/api/account/passkeys/finish", label === "" ? passkey : { ...passkey, label });
}

/** Needs a sign-in from the last 15 minutes. Every other session ends. */
export const removePasskey = (passenger: Passenger, id: string) =>
  writeAs<Account>(passenger, "DELETE", `/api/account/passkeys/${id}`);
export const renamePasskey = (passenger: Passenger, id: string, label: string) =>
  writeAs<Account>(passenger, "PATCH", `/api/account/passkeys/${id}`, { label });

export const signOut = () => changingCookie(postApi("/api/auth/sign-out", {}));

/** The tickets the vault holds. Only a signed-in passenger has any to read. */
export const vaultTicketsQuery = queryOptions({
  queryKey: ["vault-tickets"],
  queryFn: async () => (await callApi<readonly SavedTicket[]>("/api/account/tickets")).data,
});

/** Keeps tickets in the vault. One already there is left as it was, so a repeat adds nothing. */
export const importTickets = (passenger: Passenger, tickets: readonly SavedTicket[]) =>
  writeAs<TicketsImported>(passenger, "POST", "/api/account/tickets/import", { tickets });

/** The passkeys on the account that can sign here. */
export const fetchSigners = async (): Promise<readonly PasskeySigner[]> =>
  (await callApi<readonly PasskeySigner[]>("/api/account/signers")).data;

export const signersQuery = queryOptions({ queryKey: ["vault-signers"], queryFn: fetchSigners });

/** The Railcards, commutes, assist profile and Delay Repay choices that follow a passenger from device to device. */
export const railcardsQuery = queryOptions({
  queryKey: ["vault-railcards"],
  queryFn: async () => (await callApi<readonly SavedRailcard[]>("/api/account/railcards")).data,
});
export const commutesQuery = queryOptions({
  queryKey: ["vault-commutes"],
  queryFn: async () => (await callApi<readonly SavedCommute[]>("/api/account/commutes")).data,
});
/** `null` when none is kept. */
export const assistProfileQuery = queryOptions({
  queryKey: ["vault-assist-profile"],
  queryFn: async () => (await callApi<AssistProfile | null>("/api/account/assist-profile")).data,
});
export const delayRepayQuery = queryOptions({
  queryKey: ["vault-delay-repay"],
  queryFn: async () => (await callApi<DelayRepayPreference | null>("/api/account/delay-repay")).data,
});

/** The apps the passenger lets act for them. */
export const connectedAppsQuery = queryOptions({
  queryKey: ["vault-apps"],
  queryFn: async () => (await callApi<{ readonly apps: readonly ConnectedApp[] }>("/api/account/apps")).data.apps,
});
export const revokeApp = (passenger: Passenger, clientId: string) => writeAs(passenger, "DELETE", `/api/account/apps/${clientId}`);

export const saveRailcard = (passenger: Passenger, railcard: RailcardInput) =>
  writeAs<readonly SavedRailcard[]>(passenger, "PUT", "/api/account/railcards", railcard);
export const removeRailcard = (passenger: Passenger, code: string) =>
  writeAs<readonly SavedRailcard[]>(passenger, "DELETE", `/api/account/railcards/${code}`);
export const saveCommute = (passenger: Passenger, commute: CommuteInput) =>
  writeAs<readonly SavedCommute[]>(passenger, "PUT", "/api/account/commutes", commute);
export const removeCommute = (passenger: Passenger, id: string) =>
  writeAs<readonly SavedCommute[]>(passenger, "DELETE", `/api/account/commutes/${id}`);
export const saveAssistProfile = (passenger: Passenger, profile: AssistProfile) =>
  writeAs<AssistProfile>(passenger, "PUT", "/api/account/assist-profile", profile);
export const saveDelayRepay = (passenger: Passenger, preference: DelayRepayPreference) =>
  writeAs<DelayRepayPreference>(passenger, "PUT", "/api/account/delay-repay", preference);
export const recordConsent = (passenger: Passenger, change: ConsentChange) =>
  writeAs(passenger, "POST", "/api/account/consents", change);

/** Where the passenger's copy of everything the vault holds is downloaded from. */
export const EXPORT_PATH = "/api/account/export";

/** Needs a sign-in from the last 15 minutes. Every session ends, and the browser drops its cookie. */
export const deleteAccount = (passenger: Passenger) => changingCookie(writeAs(passenger, "DELETE", "/api/account"));

/** The version of the text shown beside a consent, kept with the passenger's record of agreeing to it. */
export const ASSIST_CONSENT_VERSION = "assist-profile-2027-01";
