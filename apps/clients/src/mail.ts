/** What an app's contact address is sent, declared as `clients.mail` in `pragma.ts`. */
import { Effect } from "effect";
import { errorName } from "../../accounts/src/log.ts";
import { SELF_HOST_URL } from "./contract.ts";

/** Why an app's contact is written to when nobody asked for a code. */
export type NoticeKind = "quota" | "suspended";
interface NoticeAbout {
  readonly name: string;
  readonly clientId: string;
}

const NOTICES: Readonly<Record<NoticeKind, (app: NoticeAbout) => { readonly subject: string; readonly text: string }>> = {
  quota: ({ name, clientId }) => ({
    subject: `${name} has used 80% of its day on Open GBR`,
    text: `${name} (${clientId}) has used 80% of what one app may ask of the Open GBR API in a day. At 100% its requests are refused until midnight UTC. Nothing is refused yet.\n\nIf that is more than you expect, look for a request in a render loop. If your app is simply popular, you can run your own copy, with your own limits: ${SELF_HOST_URL}\n\nThis email comes once in 24 hours at most.`,
  }),
  suspended: ({ name, clientId }) => ({
    subject: `${name} is suspended on Open GBR`,
    text: `The operator of Open GBR has suspended ${name} (${clientId}). Its requests are refused, and nobody can sign in to it, until the operator lets it work again.\n\nTo ask why, open an issue that names the id above: https://github.com/sibylline-labs/open-gbr/issues`,
  }),
};

/** Fails with the error's name. */
export const sendNotice = (
  mailer: SendEmail,
  from: string,
  { to, kind, ...app }: NoticeAbout & { readonly to: string; readonly kind: NoticeKind },
): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () => mailer.send({ from: { email: from, name: "Open GBR" }, to, ...NOTICES[kind](app) }),
    catch: errorName,
  });

/** Fails with the error's name. The code leads the subject so that mail apps offer to fill it in. */
export const sendContactCode = (
  mailer: SendEmail,
  from: string,
  message: { readonly to: string; readonly code: string },
): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () =>
      mailer.send({
        from: { email: from, name: "Open GBR" },
        to: message.to,
        subject: `${message.code} confirms your Open GBR app contact`,
        text: `Someone gave this address as the contact for an app on Open GBR. If that was you, the code is ${message.code}.\n\nEnter it within 5 minutes. If it was not you, ignore this email and the address will not be used.`,
      }),
    catch: errorName,
  });
