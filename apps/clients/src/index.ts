/**
 * `open-gbr-clients`: which apps may call the public API, who built them, from which origins, what passengers let them do, and what they
 * asked a passenger to buy. It has one entrypoint,
 * which only the gateway's service binding reaches, and answers 404 to any HTTP request.
 *
 * Every prototype method of an entrypoint is callable over its binding, so helpers are module functions.
 */
import { Hera, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  AppRegistration,
  AppUpdate,
  ByApp,
  ByBuilder,
  ByCheckout,
  ByPassenger,
  CheckoutOrderKey,
  CheckoutSettled,
  ClientRef,
  type ClientsBinding,
  ConsentDecision,
  ConsentRequest,
  ContactProof,
  GithubProof,
  GrantRevocation,
  NewCheckout,
  Nothing,
  OriginQuery,
  QuotaSpend,
  TokenRequest,
} from "./contract.ts";
import { registry } from "./door.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { answer } from "./rpc.ts";

export { CheckoutIntentDO } from "./checkout-intent-do.ts";
export { ClientRegistryDO } from "./client-registry-do.ts";
export { OAuthGrantsDO } from "./oauth-grants-do.ts";

type Input<K extends keyof ClientsBinding> = Parameters<ClientsBinding[K]>[0];

/** `srn:door:open-gbr-clients/registry`. */
export class ClientsEntrypoint extends WorkerEntrypoint<ClientsEnv> implements ClientsBinding {
  client(input: Input<"client">, meta?: HeraRpcInvokeMeta) {
    return answer("client", ClientRef, input, (body) => registry(this.env, (door) => door.client(body)), meta);
  }
  originStanding(input: Input<"originStanding">, meta?: HeraRpcInvokeMeta) {
    return answer("originStanding", OriginQuery, input, (body) => registry(this.env, (door) => door.originStanding(body)), meta);
  }
  builderPortal(input: Input<"builderPortal">, meta?: HeraRpcInvokeMeta) {
    return answer("builderPortal", ByBuilder, input, (body) => registry(this.env, (door) => door.builderPortal(body)), meta);
  }
  startGithubLink(input: Input<"startGithubLink">, meta?: HeraRpcInvokeMeta) {
    return answer("startGithubLink", ByBuilder, input, (body) => registry(this.env, (door) => door.startGithubLink(body)), meta);
  }
  finishGithubLink(input: Input<"finishGithubLink">, meta?: HeraRpcInvokeMeta) {
    return answer("finishGithubLink", GithubProof, input, (body) => registry(this.env, (door) => door.finishGithubLink(body)), meta);
  }
  unlinkGithub(input: Input<"unlinkGithub">, meta?: HeraRpcInvokeMeta) {
    return answer("unlinkGithub", ByBuilder, input, (body) => registry(this.env, (door) => door.unlinkGithub(body)), meta);
  }
  listGrants(input: Input<"listGrants">, meta?: HeraRpcInvokeMeta) {
    return answer("listGrants", ByPassenger, input, (body) => registry(this.env, (door) => door.listGrants(body)), meta);
  }
  revokeGrant(input: Input<"revokeGrant">, meta?: HeraRpcInvokeMeta) {
    return answer("revokeGrant", GrantRevocation, input, (body) => registry(this.env, (door) => door.revokeGrant(body)), meta);
  }
  registerApp(input: Input<"registerApp">, meta?: HeraRpcInvokeMeta) {
    return answer("registerApp", AppRegistration, input, (body) => registry(this.env, (door) => door.registerApp(body)), meta);
  }
  updateApp(input: Input<"updateApp">, meta?: HeraRpcInvokeMeta) {
    return answer("updateApp", AppUpdate, input, (body) => registry(this.env, (door) => door.updateApp(body)), meta);
  }
  startContact(input: Input<"startContact">, meta?: HeraRpcInvokeMeta) {
    return answer("startContact", ByApp, input, (body) => registry(this.env, (door) => door.startContact(body)), meta);
  }
  verifyContact(input: Input<"verifyContact">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyContact", ContactProof, input, (body) => registry(this.env, (door) => door.verifyContact(body)), meta);
  }
  deleteApp(input: Input<"deleteApp">, meta?: HeraRpcInvokeMeta) {
    return answer("deleteApp", ByApp, input, (body) => registry(this.env, (door) => door.deleteApp(body)), meta);
  }
  closeBuilder(input: Input<"closeBuilder">, meta?: HeraRpcInvokeMeta) {
    return answer("closeBuilder", ByBuilder, input, (body) => registry(this.env, (door) => door.closeBuilder(body)), meta);
  }
  consentView(input: Input<"consentView">, meta?: HeraRpcInvokeMeta) {
    return answer("consentView", ConsentRequest, input, (body) => registry(this.env, (door) => door.consentView(body)), meta);
  }
  decideConsent(input: Input<"decideConsent">, meta?: HeraRpcInvokeMeta) {
    return answer("decideConsent", ConsentDecision, input, (body) => registry(this.env, (door) => door.decideConsent(body)), meta);
  }
  exchangeToken(input: Input<"exchangeToken">, meta?: HeraRpcInvokeMeta) {
    return answer("exchangeToken", TokenRequest, input, (body) => registry(this.env, (door) => door.exchangeToken(body)), meta);
  }
  spendQuota(input: Input<"spendQuota">, meta?: HeraRpcInvokeMeta) {
    return answer("spendQuota", QuotaSpend, input, (body) => registry(this.env, (door) => door.spendQuota(body)), meta);
  }
  signingKeys(input: Input<"signingKeys">, meta?: HeraRpcInvokeMeta) {
    return answer("signingKeys", Nothing, input, () => registry(this.env, (door) => door.signingKeys()), meta);
  }
  openCheckout(input: Input<"openCheckout">, meta?: HeraRpcInvokeMeta) {
    return answer("openCheckout", NewCheckout, input, (body) => registry(this.env, (door) => door.openCheckout(body)), meta);
  }
  checkoutView(input: Input<"checkoutView">, meta?: HeraRpcInvokeMeta) {
    return answer("checkoutView", ByCheckout, input, (body) => registry(this.env, (door) => door.checkoutView(body)), meta);
  }
  spendCheckout(input: Input<"spendCheckout">, meta?: HeraRpcInvokeMeta) {
    return answer("spendCheckout", ByCheckout, input, (body) => registry(this.env, (door) => door.spendCheckout(body)), meta);
  }
  recordCheckoutOrder(input: Input<"recordCheckoutOrder">, meta?: HeraRpcInvokeMeta) {
    return answer("recordCheckoutOrder", CheckoutOrderKey, input, (body) => registry(this.env, (door) => door.recordCheckoutOrder(body)), meta);
  }
  checkoutOrder(input: Input<"checkoutOrder">, meta?: HeraRpcInvokeMeta) {
    return answer("checkoutOrder", ByCheckout, input, (body) => registry(this.env, (door) => door.checkoutOrder(body)), meta);
  }
  settleCheckout(input: Input<"settleCheckout">, meta?: HeraRpcInvokeMeta) {
    return answer("settleCheckout", CheckoutSettled, input, (body) => registry(this.env, (door) => door.settleCheckout(body)), meta);
  }
  refundCheckout(input: Input<"refundCheckout">, meta?: HeraRpcInvokeMeta) {
    return answer("refundCheckout", ByCheckout, input, (body) => registry(this.env, (door) => door.refundCheckout(body)), meta);
  }
  suspendApp(input: Input<"suspendApp">, meta?: HeraRpcInvokeMeta) {
    return answer("suspendApp", ClientRef, input, (body) => registry(this.env, (door) => door.suspendApp(body)), meta);
  }
  reinstateApp(input: Input<"reinstateApp">, meta?: HeraRpcInvokeMeta) {
    return answer("reinstateApp", ClientRef, input, (body) => registry(this.env, (door) => door.reinstateApp(body)), meta);
  }
  purgeApp(input: Input<"purgeApp">, meta?: HeraRpcInvokeMeta) {
    return answer("purgeApp", ClientRef, input, (body) => registry(this.env, (door) => door.purgeApp(body)), meta);
  }
}

export default Hera.worker({ fetch: () => new Response(null, { status: 404 }) }, { service: SERVICE });
