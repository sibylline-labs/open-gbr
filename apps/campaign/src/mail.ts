/** Outbound mail for verification codes and verified direct MP letters, declared as `clients.mail` in `pragma.ts`. */
import { Effect } from "effect";
import type { VerificationPurpose } from "./contract.ts";
import { type CampaignEnv, setting } from "./env.ts";
import { errorName } from "./log.ts";

const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type MailRoute =
  | { readonly via: "mail"; readonly mailer: SendEmail; readonly from: string }
  | { readonly via: "caller" };

type MailSettings = Pick<CampaignEnv, "EMAIL_FROM" | "PASSKEY_ORIGIN" | "CAMPAIGN_ALLOW_DEV_OTP">;

/** Null when outbound email is off. Local dev code return works only on loopback with `EMAIL_FROM` blank. */
export function mailRoute(env: MailSettings, mailer: SendEmail | undefined): MailRoute | null {
  const from = setting(env.EMAIL_FROM);
  if (from !== null) return mailer === undefined ? null : { via: "mail", mailer, from };
  const origin = URL.parse(setting(env.PASSKEY_ORIGIN) ?? "");
  const local = origin !== null && LOOPBACK.has(origin.hostname);
  return setting(env.CAMPAIGN_ALLOW_DEV_OTP) === "true" && local ? { via: "caller" } : null;
}

/** Strips CR/LF and control chars from header fields defensively to prevent header injection. */
function cleanHeader(value: string): string {
  return value.replace(/[\r\n\p{Cc}]+/gu, " ").trim();
}

export const sendVerificationCode = (
  mailer: SendEmail,
  from: string,
  to: string,
  code: string,
  purpose: VerificationPurpose,
): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () => {
      const action =
        purpose === "withdraw"
          ? "withdraw your signature from the Open GBR open letter"
          : "sign the Open GBR open letter or email your MP";
      return mailer.send({
        from: { email: from, name: "Open GBR" },
        to,
        subject: `${code} is your Open GBR verification code`,
        text: [
          `Your Open GBR verification code is ${code}.`,
          "",
          `Enter this code within 10 minutes to ${action}.`,
          "We do not retain your email address on the public signatory list.",
          "",
          "If you did not request this code, you can ignore this email.",
        ].join("\n"),
      });
    },
    catch: errorName,
  });

export interface DirectMpEmailInput {
  readonly toEmail: string;
  readonly toName: string;
  readonly replyToEmail: string;
  readonly senderName: string;
  readonly postalAddress: string;
  readonly postcode: string;
  readonly constituencyName: string;
  readonly subject: string;
  readonly body: string;
}

/**
 * Dispatches a constituent's plain-text letter to their MP's official `@parliament.uk` address,
 * setting `Reply-To` and `CC` to the constituent's verified email address so the MP's office can
 * reply directly and the constituent retains a copy.
 */
export const sendDirectMpEmail = (
  mailer: SendEmail,
  from: string,
  letter: DirectMpEmailInput,
): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () => {
      const safeSender = cleanHeader(letter.senderName);
      const safeSubject = cleanHeader(letter.subject);
      const safeAddress = cleanHeader(letter.postalAddress);
      const safePostcode = cleanHeader(letter.postcode);
      const safeConstituency = cleanHeader(letter.constituencyName);
      const cleanBody = letter.body.replace(/\r\n/g, "\n").trim();
      const text = [
        cleanBody,
        "",
        "---",
        `Constituent: ${safeSender}`,
        `Address: ${safeAddress}, ${safePostcode}`,
        `Constituency: ${safeConstituency}`,
        `Reply-To: ${letter.replyToEmail}`,
        "Sent by a verified constituent via https://opengbr.sibylline.group/open-letter",
      ].join("\n");

      return mailer.send({
        from: { email: from, name: `${safeSender} (via Open GBR)` },
        to: { email: letter.toEmail, name: cleanHeader(letter.toName) },
        cc: { email: letter.replyToEmail, name: safeSender },
        replyTo: { email: letter.replyToEmail, name: safeSender },
        subject: safeSubject,
        text,
      });
    },
    catch: errorName,
  });
