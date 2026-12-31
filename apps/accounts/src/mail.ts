/** How a sign-in code reaches its reader, declared as `clients.mail` in `pragma.ts`. */
import { Effect } from "effect";
import { type AccountsEnv, setting } from "./env.ts";
import { errorName } from "./log.ts";

const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type CodeRoute =
  | { readonly via: "mail"; readonly mailer: SendEmail; readonly from: string }
  | { readonly via: "caller" };

type CodeSettings = Pick<AccountsEnv, "EMAIL_FROM" | "PASSKEY_ORIGIN" | "ACCOUNTS_ALLOW_DEV_OTP">;

/** Null when emailed codes are off. A code goes back to its caller only where the caller is on this machine. */
export function codeRoute(env: CodeSettings, mailer: SendEmail | undefined): CodeRoute | null {
  const from = setting(env.EMAIL_FROM);
  if (from !== null) return mailer === undefined ? null : { via: "mail", mailer, from };
  const origin = URL.parse(setting(env.PASSKEY_ORIGIN) ?? "");
  const local = origin !== null && LOOPBACK.has(origin.hostname);
  return setting(env.ACCOUNTS_ALLOW_DEV_OTP) === "true" && local ? { via: "caller" } : null;
}

/** Fails with the error's name. The code leads the subject so that mail apps offer to fill it in. */
export const sendCode = (mailer: SendEmail, from: string, to: string, code: string): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () =>
      mailer.send({
        from: { email: from, name: "Open GBR" },
        to,
        subject: `${code} is your Open GBR sign-in code`,
        text: `Your Open GBR sign-in code is ${code}.\n\nEnter it within 5 minutes. If you did not ask for it, ignore this email.`,
      }),
    catch: errorName,
  });
