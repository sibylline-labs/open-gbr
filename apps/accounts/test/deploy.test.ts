import { describe, expect, test } from "bun:test";
import { checkDeployOrder, checkPasskeySite, checkSecretLengths } from "../../../scripts/deploy.ts";

describe("what a deploy refuses", () => {
  // admits: algorithmic: a passkey is bound to its domain for good, so a wrong pair of settings strands everyone who signs up.
  test("a site its passkeys would not work on, or that hands out codes", () => {
    const site = {
      rpId: "rail.example",
      origin: "https://tickets.rail.example",
      devCodes: "",
      domains: ["rail.example", "tickets.rail.example"],
    };
    expect(() => checkPasskeySite(site)).not.toThrow();
    expect(() => checkPasskeySite({ ...site, origin: "https://opengbr.example" })).toThrow("not where the web Worker is served");
    expect(() => checkPasskeySite({ ...site, origin: "http://tickets.rail.example" })).toThrow("not where");
    expect(() => checkPasskeySite({ ...site, rpId: "ail.example" })).toThrow("does not cover");
    expect(() => checkPasskeySite({ ...site, rpId: "" })).toThrow("does not cover");
    expect(() => checkPasskeySite({ ...site, devCodes: "true" })).toThrow("must be blank");
  });

  // admits: algorithmic: a caller uploaded before the Worker it binds is refused by Cloudflare, half way through a deploy.
  test("an order that uploads a caller first", () => {
    const accounts = { name: "accounts", env: { VAULT: { worker: "accounts" } } };
    const gateway = { name: "gateway", env: { ACCOUNTS: { worker: "accounts" }, LIMIT: {} } };
    expect(() => checkDeployOrder([accounts, gateway])).not.toThrow();
    expect(() => checkDeployOrder([gateway, accounts])).toThrow("gateway binds accounts");
  });

  // admits: boundary-io: the accounts Worker treats a short pepper as none, so email would be off with nothing said.
  test("a pepper its Worker would ignore", () => {
    expect(() => checkSecretLengths({})).not.toThrow();
    expect(() => checkSecretLengths({ OTP_PEPPER: "x".repeat(32) })).not.toThrow();
    expect(() => checkSecretLengths({ OTP_PEPPER: "x".repeat(31) })).toThrow("OTP_PEPPER must be at least 32");
  });
});
