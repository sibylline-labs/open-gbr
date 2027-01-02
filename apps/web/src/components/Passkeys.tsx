import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import type { Account } from "../../../accounts/src/contract.ts";
import { accountQuery, type Passenger, removePasskey, renamePasskey, sameSession, signersQuery } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { formatLocaleDate } from "../lib/dates.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

export interface PasskeysProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly passenger: Passenger;
  /** The session ended somewhere else. */
  readonly onOver: () => Promise<unknown>;
  /** A change is about to be made, which what the page last said was before. */
  readonly onChange: () => void;
  /** Ends the session, so that signing in again makes it a fresh one. */
  readonly onSignInAgain: () => void;
}

const takeFocus = (node: HTMLElement | null) => node?.focus();

/** The passkeys on an account, each with a way to rename it and, while something else signs in, to remove it. */
export function Passkeys({ locale, account, passenger, onOver, onChange, onSignInAgain }: PasskeysProps) {
  const queryClient = useQueryClient();
  const action = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  /** The passkey whose Rename button takes the focus when it comes back. */
  const closed = useRef<string | null>(null);
  const [open, setOpen] = useState<{ readonly id: string; readonly to: "rename" | "remove" } | null>(null);
  const [label, setLabel] = useState("");
  const [nameless, setNameless] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const onlyWayIn = account.email === null && account.passkeys.length === 1;
  const stale = action.refusal instanceof ApiError && action.refusal.code === "reauth_required";

  const show = (id: string, to: "rename" | "remove", name: string) => {
    action.clear();
    onChange();
    setDone(null);
    setNameless(false);
    setLabel(name);
    setOpen({ id, to });
  };
  const close = () => {
    action.clear();
    closed.current = open?.id ?? null;
    setOpen(null);
  };
  const change = (ask: () => Promise<unknown>, said: string) =>
    action.run(async () => {
      const stillHere = sameSession(queryClient);
      try {
        await ask();
        // Read again and not taken from the reply: by now the passenger may have signed out.
        await queryClient.invalidateQueries({ queryKey: accountQuery.queryKey });
      } catch (reason) {
        if (!(reason instanceof ApiError && reason.code === "unauthenticated")) throw reason;
        if (stillHere()) await onOver();
        return;
      }
      if (open?.to === "remove") heading.current?.focus();
      close();
      setDone(said);
      await queryClient.invalidateQueries({ queryKey: signersQuery.queryKey });
    });
  const rename = (event: FormEvent, id: string) => {
    event.preventDefault();
    const name = label.trim();
    setNameless(name === "");
    if (name !== "") void change(() => renamePasskey(passenger, id, name), t(locale, "account.passkeyRenamed"));
  };
  const problem = action.refusal !== null && (
    <Problem locale={locale} error={action.refusal}>
      {stale && (
        <Button size="sm" onClick={onSignInAgain} className="justify-self-start">
          {t(locale, "account.signInAgain")}
        </Button>
      )}
    </Problem>
  );

  return (
    <section aria-labelledby="passkeys-heading" className="border-t border-hairline pt-5">
      <h3 id="passkeys-heading" ref={heading} tabIndex={-1} className="text-row font-semibold text-ink">
        {t(locale, "account.passkeys")}
      </h3>
      {account.passkeys.length === 0 ? (
        <p className="mt-2 text-row text-ink-2">{t(locale, "account.noPasskeys")}</p>
      ) : (
        <ul className="mt-2 grid list-none divide-y divide-hairline p-0">
          {account.passkeys.map(({ id, label: rawName, createdAt }) => {
            const name = rawName === "Passkey" ? t(locale, "account.passkeyDefault") : rawName;
            return (
            <li key={id} className="flex items-start gap-3 py-3 text-row">
              <KeyRound aria-hidden="true" className="mt-1 size-4 shrink-0 text-ink-3" />
              <div className="grid min-w-0 flex-1 gap-3">
                <span className="grid">
                  <span className="wrap-anywhere text-ink">{name}</span>
                  <span className="text-ui text-ink-2">
                    {t(locale, "account.added", { date: formatLocaleDate(createdAt, locale, { timeZone: "Europe/London" }) })}
                  </span>
                </span>
                {open?.id !== id && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={action.busy}
                      ref={(node: HTMLElement | null) => {
                        if (node === null || closed.current !== id) return;
                        closed.current = null;
                        node.focus();
                      }}
                      aria-label={t(locale, "account.passkeyRenameNamed", { name })}
                      onClick={() => show(id, "rename", name)}
                    >
                      <Pencil aria-hidden="true" />
                      {t(locale, "account.passkeyRename")}
                    </Button>
                    {!onlyWayIn && (
                      <Button
                        size="sm"
                        disabled={action.busy}
                        aria-label={t(locale, "saved.removeNamed", { name })}
                        onClick={() => show(id, "remove", name)}
                      >
                        <Trash2 aria-hidden="true" />
                        {t(locale, "saved.remove")}
                      </Button>
                    )}
                  </div>
                )}
                {onlyWayIn && <p className="text-ui text-ink-2">{t(locale, "account.passkeyOnly")}</p>}
                {open?.id === id && open.to === "rename" && (
                  <form noValidate onSubmit={(event) => rename(event, id)} className="grid justify-items-start gap-4">
                    <Field
                      label={t(locale, "account.label")}
                      error={nameless ? t(locale, "account.passkeyNameNeeded") : undefined}
                      className="w-full"
                    >
                      <Input
                        autoFocus
                        autoComplete="off"
                        maxLength={64}
                        value={label}
                        onChange={(e) => {
                          setLabel(e.currentTarget.value);
                          setNameless(false);
                        }}
                      />
                    </Field>
                    {problem}
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" size="sm" disabled={action.busy}>
                        {t(locale, "account.passkeySave")}
                      </Button>
                      <Button size="sm" disabled={action.busy} onClick={close}>
                        {t(locale, "account.passkeyCancel")}
                      </Button>
                    </div>
                  </form>
                )}
                {open?.id === id && open.to === "remove" && (
                  <div role="group" aria-labelledby="remove-passkey-heading" className="grid justify-items-start gap-4">
                    <h4
                      id="remove-passkey-heading"
                      tabIndex={-1}
                      ref={takeFocus}
                      className="min-w-0 max-w-full text-row font-semibold wrap-anywhere text-ink"
                    >
                      {t(locale, "account.passkeyRemoveHeading", { name })}
                    </h4>
                    <p className="text-row text-ink-2">{t(locale, "account.passkeyRemoveNote")}</p>
                    {problem}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={action.busy}
                        onClick={() => change(() => removePasskey(passenger, id), t(locale, "account.passkeyRemoved", { name }))}
                      >
                        <Trash2 aria-hidden="true" />
                        {t(locale, "account.passkeyRemoveConfirm")}
                      </Button>
                      <Button size="sm" disabled={action.busy} onClick={close}>
                        {t(locale, "account.passkeyKeep")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </li>
            );
          })}
        </ul>
      )}
      {done !== null && (
        <Status live tone="good" className="mt-3 min-w-0 wrap-anywhere">
          {done}
        </Status>
      )}
    </section>
  );
}
