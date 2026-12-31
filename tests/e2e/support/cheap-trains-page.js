// What the Cheap Trains page does. `cheap-trains.ts` serves it as it is.
const { api, clientId, search } = globalThis.app;
const say = (id, words) => {
  document.getElementById(id).textContent = String(words);
};
const on = (id, act) => document.getElementById(id).addEventListener("click", () => void act());
const text = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const home = `${location.origin}/`;
const read = (reply) => reply.json();
const { authorization_endpoint, token_endpoint } = await read(await fetch(`${api}/.well-known/oauth-authorization-server`));
let token = "";
const call = (path, init = {}) =>
  fetch(`${api}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });

on("sign-in", async () => {
  const verifier = text(crypto.getRandomValues(new Uint8Array(48)));
  sessionStorage.setItem("verifier", verifier);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = { response_type: "code", client_id: clientId, redirect_uri: home, code_challenge: text(digest), code_challenge_method: "S256", scope: "rail:read live:read tickets:read checkout:intent", state: "s" };
  location.assign(`${authorization_endpoint}?${new URLSearchParams(query)}`);
});
on("search", async () => {
  say("status", "asking");
  try {
    // A browser may answer from its own copy. This button asks the API.
    const reply = await call(search, { cache: "no-store" });
    const body = await read(reply);
    say("trains", reply.ok ? body.data.journeys.length : 0);
    say("retry", reply.headers.get("retry-after") ?? "");
    say("way-out", body.fields?.selfHost ?? "");
    say("status", reply.status);
  } catch {
    say("status", "blocked");
  }
});
on("buy", async () => {
  // The page asks for a bargain. The API does not listen.
  const wanted = { kind: "ticket", redirectUri: home, from: "PAD", to: "CDF", date: "2027-01-12", departAfter: "09:00", farePence: 800 };
  const { data } = await read(await call("/v1/checkout/intents", { method: "POST", body: JSON.stringify(wanted) }));
  location.assign(data.ceremonyUrl);
});

const back = new URLSearchParams(location.search);
if (back.has("utn")) say("bought", back.get("utn"));
const code = back.get("code");
if (code !== null) {
  const form = { grant_type: "authorization_code", client_id: clientId, code, code_verifier: sessionStorage.getItem("verifier"), redirect_uri: home };
  const reply = await read(await fetch(token_endpoint, { method: "POST", body: new URLSearchParams(form) }));
  token = reply.access_token;
  history.replaceState(null, "", "/");
  say("scope", reply.scope);
}
say("ready", "yes");
