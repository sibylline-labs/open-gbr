/**
 * Where passkeys belong, read by the accounts Worker, which makes them, and by the gateway, which holds every Mandate
 * to the same two values. A fork that serves another domain changes them here, once: a passkey works only on the domain
 * it was made for.
 */
export const hostedSite = { PASSKEY_RP_ID: "opengbr.sibylline.group", PASSKEY_ORIGIN: "https://opengbr.sibylline.group" };
export const localSite = { PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: "http://localhost:3000" };
