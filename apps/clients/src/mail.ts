/** How a contact code reaches its reader, declared as `clients.mail` in `pragma.ts`. */
import { Effect } from "effect";
import { errorName } from "../../accounts/src/log.ts";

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
