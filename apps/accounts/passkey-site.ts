/**
 * Where passkeys belong, read by the accounts Worker, which makes them, and by the gateway, which holds every Mandate
 * to the same two values. A fork that serves another domain changes them here, once: a passkey works only on the domain
 * it was made for.
 */
export const hostedSite = { PASSKEY_RP_ID: "opengbr.sibylline.group", PASSKEY_ORIGIN: "https://opengbr.sibylline.group" };
/** Who signs access tokens, and the API they are good for. The gateway serves the second at its public hostname. */
export const hostedOAuth = { OAUTH_ISSUER: hostedSite.PASSKEY_ORIGIN, API_ORIGIN: "https://api.opengbr.sibylline.group" };
export const localSite = { PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: "http://localhost:3000" };
export const localOAuth = { OAUTH_ISSUER: localSite.PASSKEY_ORIGIN, API_ORIGIN: "http://localhost:8787" };
