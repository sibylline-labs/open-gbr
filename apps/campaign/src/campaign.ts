/** The Worker's one door, wired from `pragma.ts`: what a caller admitted at `campaign` may ask for. */
import { Hera } from "@sibylline-labs/hera";
import { Effect, Option } from "effect";
import service from "../pragma.ts";
import {
  CampaignCodes,
  type ListSignatories,
  type MpEmailSentResult,
  type OpenLetterSummary,
  type PostcodeLookup,
  type RecordMailto,
  type SendMpEmail,
  type SignOpenLetter,
  type StartVerificationFrom,
  type VerificationStarted,
  type VerifyCodeFrom,
  type WithdrawSignature,
} from "./contract.ts";
import type { CampaignEnv } from "./env.ts";
import { log, misconfigured } from "./log.ts";
import { mailRoute, sendDirectMpEmail, sendVerificationCode } from "./mail.ts";
import { openLetterLedger } from "./namer.ts";
import { isOfficialParliamentEmail, lookupMpByPostcode, type ParliamentFetcher } from "./parliament.ts";
import { usablePepper } from "./secrets.ts";

const operations = (
  env: CampaignEnv,
  mailer: SendEmail | undefined,
  parliamentFetch: ParliamentFetcher,
) => ({
  lookupMp: ({ postcode }: typeof PostcodeLookup.Type) =>
    lookupMpByPostcode(postcode, {
      ...(env.PARLIAMENT_API_BASE ? { baseUrl: env.PARLIAMENT_API_BASE } : {}),
      fetcher: parliamentFetch,
    }),

  summary: (query: typeof ListSignatories.Type) =>
    Effect.map(openLetterLedger(env).summary(query), (data): OpenLetterSummary => ({
      ...data,
      directSendEnabled: mailRoute(env, mailer) !== null && usablePepper(env.OTP_PEPPER) !== null,
    })),

  startVerification: ({ email, purpose, network = "" }: typeof StartVerificationFrom.Type) =>
    Effect.gen(function* () {
      const route = mailRoute(env, mailer);
      if (route === null) return yield* misconfigured("EMAIL_FROM");
      const ledger = openLetterLedger(env);
      const { id, code } = yield* ledger.issueCode({ email, purpose, network });
      if (route.via === "caller") {
        return { sent: true, attempt: id, devCode: code } satisfies VerificationStarted;
      }
      yield* sendVerificationCode(route.mailer, route.from, email, code, purpose).pipe(
        Effect.catch((name: string) =>
          Effect.gen(function* () {
            yield* log.error("campaign.email_failed", { stage: "verification", error_name: name });
            yield* ledger.withdrawCode({ id });
            return yield* CampaignCodes.make("unavailable");
          }),
        ),
      );
      return { sent: true, attempt: id } satisfies VerificationStarted;
    }),

  verifyCode: ({ email, code, purpose, attempt, network = "" }: typeof VerifyCodeFrom.Type) =>
    openLetterLedger(env).redeemCode({ email, code, purpose, network, ...(attempt === undefined ? {} : { attempt }) }),

  signLetter: (body: typeof SignOpenLetter.Type) =>
    Effect.gen(function* () {
      let constituencyId = body.constituencyId ?? null;
      let constituencyName = body.constituencyName ?? null;
      let mpName = body.mpName ?? null;

      if (body.postcode && (constituencyId === null || constituencyName === null)) {
        const resolved = yield* lookupMpByPostcode(body.postcode, {
          ...(env.PARLIAMENT_API_BASE ? { baseUrl: env.PARLIAMENT_API_BASE } : {}),
          fetcher: parliamentFetch,
        }).pipe(Effect.option);
        if (Option.isSome(resolved)) {
          constituencyId = resolved.value.constituencyId;
          constituencyName = resolved.value.constituencyName;
          mpName = resolved.value.name;
        }
      }

      return yield* openLetterLedger(env).commitSignature({
        token: body.token,
        displayName: body.displayName,
        roleOrOrg: body.roleOrOrg && body.roleOrOrg.length > 0 ? body.roleOrOrg : null,
        constituencyId,
        constituencyName,
        mpName,
      });
    }),

  sendMpEmail: (body: typeof SendMpEmail.Type) =>
    Effect.gen(function* () {
      const route = mailRoute(env, mailer);
      if (route === null) return yield* misconfigured("EMAIL_FROM");

      const mp = yield* lookupMpByPostcode(body.postcode, {
        ...(env.PARLIAMENT_API_BASE ? { baseUrl: env.PARLIAMENT_API_BASE } : {}),
        fetcher: parliamentFetch,
      });
      if (mp.vacant || mp.memberId === null || mp.name === null) {
        return yield* CampaignCodes.make("mp_vacant");
      }
      if (!isOfficialParliamentEmail(mp.email)) {
        return yield* CampaignCodes.make("mp_no_email");
      }

      const ledger = openLetterLedger(env);
      const reserved = yield* ledger.reserveMpSend({
        token: body.token,
        memberId: mp.memberId,
        constituencyId: mp.constituencyId,
      });

      if (route.via === "mail") {
        yield* sendDirectMpEmail(route.mailer, route.from, {
          toEmail: mp.email,
          toName: mp.fullTitle ?? mp.name,
          replyToEmail: reserved.replyToEmail,
          senderName: body.senderName,
          postalAddress: body.postalAddress,
          postcode: mp.postcode,
          constituencyName: mp.constituencyName,
          subject: body.subject,
          body: body.body,
        }).pipe(
          Effect.catch((name: string) =>
            Effect.gen(function* () {
              yield* log.error("campaign.email_failed", { stage: "mp_letter", error_name: name });
              yield* ledger.releaseMpSend({ id: reserved.id });
              return yield* CampaignCodes.make("unavailable");
            }),
          ),
        );
      }

      return {
        sent: true,
        toName: mp.fullTitle ?? mp.name,
        constituencyName: mp.constituencyName,
        ccEmail: reserved.replyToEmail,
        mpLettersSent: reserved.mpLettersSent,
      } satisfies MpEmailSentResult;
    }),

  recordMailto: (body: typeof RecordMailto.Type) => openLetterLedger(env).recordMailto(body),

  withdrawSignature: (body: typeof WithdrawSignature.Type) => openLetterLedger(env).withdrawSignature(body),
});

const campaignWorker = Hera.createWorker<CampaignEnv>()(
  service,
  {
    campaign: ({ env, clients }) => Effect.succeed(operations(env, clients.mail, clients.parliament)),
  },
  {
    clients: {
      mail: (env: CampaignEnv) => env.EMAIL,
      parliament: (): ParliamentFetcher => (input, init) => fetch(input, init),
    },
    singleTenant: { because: "One public open letter campaign for DFTO 069/25; no org tenancy." },
  },
);

/** Runs one operation through `srn:door:open-gbr-campaign/campaign`. */
export const campaign = <A, E>(
  env: CampaignEnv,
  run: (door: ReturnType<typeof operations>) => Effect.Effect<A, E>,
) => Effect.flatMap(campaignWorker.dispatch("campaign", { env, org: null }), run);
