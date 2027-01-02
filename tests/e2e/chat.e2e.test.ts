import { afterEach, describe, expect, test } from "bun:test";
import { printScope } from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import { softPasskey } from "../../apps/accounts/test/support/passkey.ts";
import { startTopology, type OutboundHandler, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { namedIn } from "./support/site.ts";

const SESSION = "3f0c8f6e-2b0a-4a53-9d0e-5a1f6a1f0c11";
const KEY = "open-gbr-e2e-model-key";
const WORDS = "Is there a cheaper way from London Paddington to Cardiff tomorrow?";

let topology: TopologyHandle | undefined;
afterEach(async () => {
  await topology?.dispose();
  topology = undefined;
});

/** The built web, gateway, accounts, rail and chat Workers, and one browser on the site. */
async function site(chat: { vars?: Record<string, string>; secrets?: Record<string, string>; outbound?: OutboundHandler }) {
  const running = await startTopology({
    originHost: "localhost",
    ...(chat.outbound === undefined ? {} : { outboundService: chat.outbound }),
    workers: (origin) => [
      { appDir: "apps/web" },
      {
        appDir: "apps/gateway",
        vars: { PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: origin },
        secrets: {
          SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b",
          TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b",
        },
      },
      { appDir: "apps/journey" },
      { appDir: "apps/darwin-ingest", secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
      { appDir: "apps/tis", vars: { HERA_LOCAL_WORKERD: "1" }, secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" } },
      {
        appDir: "apps/accounts",
        vars: { HERA_LOCAL_WORKERD: "1", EMAIL_FROM: "", PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: origin },
        secrets: { OTP_PEPPER: "open-gbr-e2e-otp-pepper-0123456789" },
      },
      { appDir: "apps/chat", vars: { HERA_LOCAL_WORKERD: "1", CHAT_MODE: "", ...chat.vars }, secrets: chat.secrets ?? {} },
    ],
  });
  topology = running;
  const origin = `http://localhost:${new URL(running.url).port}`;
  let cookie = "";
  // Not the harness's own `fetch`, which waits for a whole body.
  const send = async (path: string, body: unknown, method = "POST", from = origin) => {
    const response = await fetch(new URL(path, origin), {
      method,
      headers: { origin: from, "content-type": "application/json", ...(cookie === "" ? {} : { cookie }), ...namedIn(cookie) },
      body: JSON.stringify(body),
    });
    const [set] = response.headers.getSetCookie();
    if (set !== undefined) cookie = set.split(";")[0]!;
    return response;
  };
  const ask = (content: string, more: object = {}) =>
    send("/api/chat/stream", { sessionId: SESSION, messages: [{ role: "user", content }], ...more });
  const signUp = async () => {
    const phone = await softPasskey({ rpId: "localhost", origin });
    const { data } = (await (await send("/api/auth/passkey/register/start", {})).json()) as { data: { challenge: string } };
    expect((await send("/api/auth/passkey/register/finish", await phone.register(data.challenge))).status).toBe(200);
  };
  return { ask, send, signUp, origin };
}

async function readUntil(reader: ReadableStreamDefaultReader<string>, marker: string): Promise<string> {
  let text = "";
  while (!text.includes(marker)) {
    const part = await reader.read();
    if (part.done) {
      throw new Error(`SSE stream ended before ${JSON.stringify(marker)} (received: ${JSON.stringify(text)})`);
    }
    text += part.value;
  }
  return text;
}

const sse = (chunk: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`);
const isLogged = (log: string) => log.includes("chat.turn");
const framesIn = (text: string): any[] =>
  text
    .split("\n\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));
const offerIn = (text: string) => framesIn(text).find(({ type }) => type === "action_proposal")?.proposal;

describe("the concierge in workerd", () => {
  // admits: integration: page, gateway, vault, chat and Journey are five Workers, and only the vault may say which Railcard applies.
  test("answers by rule with no key, prices with the passenger's own Railcard, and stops at the 21st turn", async () => {
    const { ask, send, signUp } = await site({ vars: { CHAT_MODE: "deterministic" } });
    const buy = "Buy the cheapest ticket from London Paddington to Cardiff on 2027-01-12 at 11:00";
    const claimed = { userId: "someone", passengerContext: { railcards: ["YNG"] }, passenger: { railcards: ["YNG"] } };
    const guest = await ask(buy, claimed);
    expect([guest.status, guest.headers.get("content-type")]).toEqual([200, "text/event-stream; charset=utf-8"]);
    const full = offerIn(await guest.text());
    expect(full).toMatchObject({ kind: "rail:ticket_issue", crsRoute: "PAD-CDF", railcard: null });
    expect(full.scope).toContain(String(full.maxPence));

    await signUp();
    expect((await send("/api/account/railcards", { code: "YNG", isDefault: true }, "PUT")).status).toBe(200);
    const text = await (await ask(buy)).text();
    expect(framesIn(text)[0]).toEqual({ type: "open", mode: "deterministic", signedIn: true });
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
    const less = offerIn(text);
    expect(less.railcard).toBe("YNG");
    expect(less.maxPence).toBeLessThan(full.maxPence);

    expect((await send("/api/chat/stream", {}, "POST", "https://evil.example")).status).toBe(403);
    // The gateway's limiter counts 20 a minute too, so the last turns are refused by whichever is first.
    const statuses: number[] = [];
    for (let turn = 0; turn < 21; turn += 1) {
      const answer = await ask("help");
      statuses.push(answer.status);
      await answer.text();
    }
    expect(statuses.at(0)).toBe(200);
    expect(statuses.at(-1)).toBe(429);
  }, 120_000);

  // admits: integration: the rules tool, the vault and the ticket route are in five Workers, and the chat Worker is in none of the last.
  test("cites the rules or hands over, and sells only what the passenger signs themselves", async () => {
    const { ask, send, origin } = await site({ vars: { CHAT_MODE: "deterministic" } });
    const policyIn = async (question: string) =>
      framesIn(await (await ask(question)).text()).find(({ type }) => type === "tool_result");
    expect(await policyIn("What are my rights if my train is cancelled?")).toMatchObject({
      tool: "rail_lookup_policy",
      data: { abstained: false, warnings: [], citations: [{ clause: "28.3" }, { clause: "30.1" }] },
    });
    expect(await policyIn("Is my off-peak ticket valid on the 17:00?")).toMatchObject({
      data: {
        abstained: true,
        reason: "unverified_restriction",
        warnings: [],
        escalation: { conversationSummary: "Time restriction check \u2014 Off-Peak ticket, 17:00 train.", warnings: [] },
      },
    });

    // The runtime has no Welsh date names of its own, and Welsh answers use Welsh station names.
    const welsh = await (await ask("Prynu tocyn PAD i CDF 2027-01-12", { locale: "cy-GB" })).text();
    const welshText = framesIn(welsh).flatMap((frame) => (frame.type === "text" ? [frame.delta] : [])).join("");
    expect(welshText).toContain("Dydd Mawrth, 12 Ionawr");
    expect(welshText).toContain("Llundain Paddington");
    expect(welshText).toContain("Caerdydd Canolog");

    // Typing "help" with a page journey returns the help overview rather than a fare lookup.
    const helpFrames = framesIn(await (await ask("help", { route: { page: "results", from: "PAD", to: "CDF", date: "2027-01-12" } })).text());
    expect(helpFrames.filter(({ type }) => type === "tool_call")).toEqual([]);
    expect(helpFrames.flatMap((frame) => (frame.type === "text" ? [frame.delta] : [])).join("")).toContain("I can look up fares");

    const offer = offerIn(await (await ask("Buy the cheapest ticket from London Paddington to Cardiff on 2027-01-12 at 11:00")).text());
    const passkey = await createSoftAuthenticator({ rpId: "localhost", origin });
    const now = Math.floor(Date.now() / 1000);
    const mandate = await passkey.signRootProof({
      request_id: "req_e2e_chat_offer_001",
      iat: now - 10,
      exp: now + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: [offer.scope],
      principal: { _tag: "member", member_id: "passenger_e2e_chat" },
    });
    const bought = await send(offer.submitTo, { from: offer.from, to: offer.to, date: offer.date, departAfter: offer.departAfter, farePence: offer.maxPence, mandate });
    expect(bought.status).toBe(200);
  }, 120_000);

  // admits: integration: three Workers pass the stream on, and any one of them that waited for its end would still pass every other test.
  test("sends a model's words on as they come, and writes none of them to its log", async () => {
    const sent: { readonly url: string; readonly key: string | null; readonly body: string }[] = [];
    const gate = Promise.withResolvers<void>();
    const { ask } = await site({
      secrets: { CHAT_LLM_API_KEY: KEY, CHAT_LLM_BASE_URL: "https://model.example/v1" },
      outbound: async (request) => {
        if (new URL(request.url).hostname !== "model.example") return undefined;
        sent.push({ url: request.url, key: request.headers.get("authorization"), body: await request.text() });
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(sse({ choices: [{ delta: { content: "Splitting at Didcot " } }] }));
              await gate.promise;
              controller.enqueue(sse({ choices: [{ delta: { content: "may cost less." } }] }));
              controller.enqueue(sse({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 12 } }));
              controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const response = await ask(WORDS);
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = await readUntil(reader, "Splitting at Didcot");
    expect(text).not.toContain("may cost less.");
    gate.resolve();
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += part.value;
    expect(text).toContain("may cost less.");
    expect(framesIn(text).at(-1)).toMatchObject({ type: "done", finish: "complete" });
    expect(sent.map(({ url, key }) => [url, key])).toEqual([["https://model.example/v1/chat/completions", `Bearer ${KEY}`]]);

    await topology!.waitForTail((events) => isLogged(JSON.stringify(events)));
    const log = JSON.stringify(topology!.tailEvents());
    for (const secret of [WORDS, "cheaper way", "Splitting at Didcot", KEY]) expect(log).not.toContain(secret);
  }, 120_000);

  // admits: integration: a passenger who leaves is known to the web Worker first, and the chat Worker has to hear of it to stop the model.
  test("ends the turn when the passenger leaves", async () => {
    const { ask } = await site({
      secrets: { CHAT_LLM_API_KEY: KEY, CHAT_LLM_BASE_URL: "https://model.example/v1" },
      outbound: (request) =>
        new URL(request.url).hostname === "model.example"
          ? new Response(
              new ReadableStream({
                start: (controller) => controller.enqueue(sse({ choices: [{ delta: { content: "Splitting at Didcot " } }] })),
              }),
              { headers: { "content-type": "text/event-stream" } },
            )
          : undefined,
    });
    const response = await ask(WORDS);
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    await readUntil(reader, "Splitting at Didcot");
    expect(isLogged(JSON.stringify(topology!.tailEvents()))).toBe(false);
    await reader.cancel();
    const events = await topology!.waitForTail((seen) => isLogged(JSON.stringify(seen)), 20_000);
    expect(JSON.stringify(events)).toContain("cancelled");
  }, 120_000);

  // admits: integration: both switches are settings of the built Worker, and neither may reach a model.
  test("refuses with no key, and with a budget of 0", async () => {
    const unset = await site({});
    const refused = await unset.ask(WORDS);
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([503, "chat_model_unconfigured"]);
    await topology!.dispose();

    const off = await site({
      vars: { CHAT_DAILY_BUDGET_PENCE: "0" },
      secrets: { CHAT_LLM_API_KEY: KEY, CHAT_LLM_BASE_URL: "https://model.example/v1" },
    });
    const spent = await off.ask(WORDS);
    expect([spent.status, Number(spent.headers.get("retry-after")) > 0]).toEqual([429, true]);
    expect(await spent.json()).toMatchObject({ code: "chat_budget_exhausted" });
  }, 120_000);

  // admits: integration: Passenger Assist status, Slide 11 order status, and Mandate-signed change and refund proposals cross seven Workers while keeping open-gbr-chat free of TIS bindings and Mandate bytes.
  test("answers Aftercare lookups via gateway and signs refund and change proposals out of band", async () => {
    const { ask, send, signUp, origin } = await site({ vars: { CHAT_MODE: "deterministic" } });
    await signUp();

    const futureDate = (() => {
      const days = 7 + ((6 - new Date(Date.now() + 7 * 86_400_000).getUTCDay() + 7) % 7);
      return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    })();
    const searchRes = await fetch(new URL(`/api/journeys/search?from=PAD&to=CDF&date=${futureDate}&departAfter=10:00`, origin));
    const searchData = (await searchRes.json()) as {
      journeys: {
        departure: { time: string };
        arrival: { time: string };
        ticketOptions: { band: string; kind: string; travelClass: string; validForDeparture: boolean; ticketCode: string; partyTotalPence: number; description: string }[];
      }[];
    };
    const train = searchData.journeys[0]!;
    const offPeak = train.ticketOptions.find((opt) => opt.band === "offPeak" && opt.kind === "single" && opt.travelClass === "standard" && opt.validForDeparture)!;

    const passkey = await createSoftAuthenticator({ rpId: "localhost", origin });
    const signScope = async (requestId: string, scope: string) => {
      const now = Math.floor(Date.now() / 1000);
      return passkey.signRootProof({
        request_id: requestId,
        iat: now - 10,
        exp: now + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [scope],
        principal: { _tag: "member", member_id: "passenger_e2e_aftercare" },
      });
    };

    const issueScope = printScope({
      domain: "rail",
      action: "ticket_issue",
      params: [
        ["crs_route", "PAD-CDF"],
        ["max_pence", String(offPeak.partyTotalPence)],
      ],
    });
    const issueRes = await send("/api/tickets/issue", {
      from: "PAD",
      to: "CDF",
      date: futureDate,
      departAfter: train.departure.time,
      farePence: offPeak.partyTotalPence,
      ticketCode: offPeak.ticketCode,
      travelClass: "standard",
      couponType: "single",
      mandate: await signScope("req_e2e_aftercare_issue_01", issueScope),
    });
    expect(issueRes.status).toBe(200);
    const issued = (await issueRes.json()) as {
      reconcileKey: string;
      eticket: { utn: string; barcode233: string; totalPence: number; watermarkBanner: string };
      fareDisplay: string;
    };

    const importTicket = async (utn: string, barcode233: string, travelDate: string, farePence: number, departure: string, arrival: string, ticketCode: string) => {
      const res = await send("/api/account/tickets/import", {
        tickets: [
          {
            utn,
            barcode233,
            originCrs: "PAD",
            destCrs: "CDF",
            travelDate,
            farePence,
            meta: JSON.stringify({
              corridorLabel: "PAD -> CDF",
              fareDisplay: issued.fareDisplay,
              watermark: issued.eticket.watermarkBanner,
              savedAtIso: new Date().toISOString(),
              trip: {
                from: "PAD",
                to: "CDF",
                date: travelDate,
                departure,
                arrival,
                farePence,
                ticketCode,
                ticketName: offPeak.description,
                travelClass: "standard",
                couponType: "single",
                adults: 1,
                children: 0,
                passengerName: "",
                seats: { quiet: false, table: false, window: false, power: false },
                signer: "test",
              },
            }),
          },
        ],
      });
      expect(res.status).toBe(200);
    };
    await importTicket(issued.eticket.utn, issued.eticket.barcode233, futureDate, issued.eticket.totalPence, train.departure.time, train.arrival.time, offPeak.ticketCode);

    // 1. Passenger Assist status lookup (strips notes & needs before crossing into open-gbr-chat).
    const assistNote = "secret assist note e2e do not leak";
    const assistCreate = await fetch(new URL("/api/assist", origin), {
      method: "POST",
      headers: { "content-type": "application/json", "x-rail-ticket": issued.eticket.barcode233 },
      body: JSON.stringify({
        leg: "outward",
        date: futureDate,
        trains: [{ from: "PAD", to: "CDF", operator: "GW", departs: train.departure.time }],
        needs: { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false },
        notes: assistNote,
      }),
    });
    expect(assistCreate.status).toBe(200);

    const assistText = await (await ask("Check my Passenger Assist status", { route: { page: "tickets", from: "PAD", to: "CDF", date: futureDate, utn: issued.eticket.utn } })).text();
    expect(framesIn(assistText).find(({ type }) => type === "tool_result")).toMatchObject({
      tool: "rail_get_assist_status",
      ok: true,
      data: { utn: issued.eticket.utn, requests: [{ status: "submitted" }] },
    });
    expect(assistText).not.toContain(assistNote);
    expect(assistText).not.toContain(issued.eticket.barcode233);
    await Bun.sleep(2_200);
    const confirmedText = await (await ask("Check my Passenger Assist status", { route: { page: "tickets", from: "PAD", to: "CDF", date: futureDate, utn: issued.eticket.utn } })).text();
    expect(framesIn(confirmedText).find(({ type }) => type === "tool_result")).toMatchObject({
      tool: "rail_get_assist_status",
      ok: true,
      data: { utn: issued.eticket.utn, requests: [{ status: "confirmed" }] },
    });

    // 2. Slide 11 order status lookup (counted against ORDER_LIMIT, returns status only without UTN/barcode).
    const orderText = await (await ask("I paid, where is my ticket?", { route: { page: "tickets", orderKey: issued.reconcileKey } })).text();
    const orderResult = framesIn(orderText).find(({ type }) => type === "tool_result");
    expect(orderResult).toMatchObject({
      tool: "rail_check_order_status",
      ok: true,
      data: { reconcileKey: issued.reconcileKey, status: "issued" },
    });
    expect(JSON.stringify(orderResult)).not.toContain(issued.eticket.utn);
    expect(JSON.stringify(orderResult)).not.toContain(issued.eticket.barcode233);

    // 3. Booking change quote & out-of-band rail:ticket_change Mandate sign-off.
    const changeText = await (await ask("Change my ticket to another train", { route: { page: "tickets", from: "PAD", to: "CDF", date: futureDate, utn: issued.eticket.utn } })).text();
    const changeOffer = offerIn(changeText);
    expect(changeOffer).toMatchObject({
      kind: "rail:ticket_change",
      submitTo: "/api/tickets/change",
      ticketUtn: issued.eticket.utn,
      crsRoute: "PAD-CDF",
    });
    const changedRes = await send(changeOffer.submitTo, {
      barcode233: issued.eticket.barcode233,
      date: changeOffer.date,
      departs: changeOffer.departs,
      ticketCode: changeOffer.ticketCode,
      travelClass: changeOffer.travelClass,
      mandate: await signScope("req_e2e_aftercare_change_01", changeOffer.scope),
    });
    expect(changedRes.status).toBe(200);
    const changed = (await changedRes.json()) as {
      ticket: { utn: string; barcode233: string; farePence: number; date: string; departs: string; ticketCode: string };
    };
    expect(changed.ticket.utn).not.toBe(issued.eticket.utn);

    // 4. Import the replacement ticket, quote a refund in chat, and sign rail:ticket_refund out of band.
    await importTicket(changed.ticket.utn, changed.ticket.barcode233, changed.ticket.date, changed.ticket.farePence, changed.ticket.departs, changeOffer.arrives, changed.ticket.ticketCode);
    const refundText = await (await ask("Refund my ticket", { route: { page: "tickets", from: "PAD", to: "CDF", date: changed.ticket.date, utn: changed.ticket.utn } })).text();
    const refundOffer = offerIn(refundText);
    expect(refundOffer).toMatchObject({
      kind: "rail:ticket_refund",
      submitTo: "/api/tickets/refund",
      ticketUtn: changed.ticket.utn,
    });
    expect(refundOffer.maxPence).toBeGreaterThan(0);
    const refundedRes = await send(refundOffer.submitTo, {
      barcode233: changed.ticket.barcode233,
      mandate: await signScope("req_e2e_aftercare_refund_01", refundOffer.scope),
    });
    expect(refundedRes.status).toBe(200);
    expect(await refundedRes.json()).toMatchObject({ ok: true, utn: changed.ticket.utn, status: "refunded" });

    await topology!.waitForTail((events) => isLogged(JSON.stringify(events)));
    const tail = JSON.stringify(topology!.tailEvents());
    for (const secret of [assistNote, issued.eticket.barcode233, changed.ticket.barcode233]) expect(tail).not.toContain(secret);
  }, 120_000);
});
