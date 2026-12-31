/**
 * `open-gbr-clients`: which apps may call the public API, who built them, and from which origins. It has one entrypoint,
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
  ClientRef,
  type ClientsBinding,
  ContactProof,
  GithubProof,
  OriginQuery,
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
  suspendApp(input: Input<"suspendApp">, meta?: HeraRpcInvokeMeta) {
    return answer("suspendApp", ClientRef, input, (body) => registry(this.env, (door) => door.suspendApp(body)), meta);
  }
  reinstateApp(input: Input<"reinstateApp">, meta?: HeraRpcInvokeMeta) {
    return answer("reinstateApp", ClientRef, input, (body) => registry(this.env, (door) => door.reinstateApp(body)), meta);
  }
}

export default Hera.worker({ fetch: () => new Response(null, { status: 404 }) }, { service: SERVICE });
