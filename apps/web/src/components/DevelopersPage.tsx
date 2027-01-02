import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Unlink } from "lucide-react";
import { useEffect, useState } from "react";
import type { Account } from "../../../accounts/src/contract.ts";
import type { BuilderPortal } from "../../../clients/src/contract.ts";
import { accountQuery, type Passenger, sameSession, sessionChanged } from "../lib/account.ts";
import { ApiError } from "../lib/api.ts";
import { formatLocaleDate } from "../lib/dates.ts";
import {
  type DevelopersSearch,
  type GithubReturned,
  linkGithub,
  portalQuery,
  registerApp,
  appShower,
  unlinkGithub,
} from "../lib/developers.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { SignedOut } from "./AccountPage.tsx";
import { useApp } from "./AppState.tsx";
import { DeveloperApp, type Guard } from "./DeveloperApp.tsx";
import { DeveloperAppForm } from "./DeveloperAppForm.tsx";
import { Page } from "./Page.tsx";
import { Problem } from "./Problem.tsx";
import { SignedInAs } from "./SignedInAs.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

const APPS_AT_MOST = 10;

interface GithubCardProps {
  readonly locale: Locale;
  readonly linked: BuilderPortal["github"]["linked"];
  readonly guard: Guard;
}

function GithubCard({ locale, linked, guard }: GithubCardProps) {
  const queryClient = useQueryClient();
  const action = useAction();
  const unlink = async (passenger: Passenger) => {
    await unlinkGithub(passenger);
    await queryClient.invalidateQueries({ queryKey: portalQuery.queryKey });
  };
  return (
    <Card render={<section aria-labelledby="github-heading" />} className="grid justify-items-start gap-4">
      <h2 id="github-heading" className="type-h3 text-ink">
        {t(locale, "developers.github")}
      </h2>
      {linked === null ? (
        <p className="max-w-copy text-row text-ink-2">{t(locale, "developers.githubNote")}</p>
      ) : (
        <div className="grid gap-1">
          <Status tone="good">{t(locale, "developers.githubLinked", { login: linked.login })}</Status>
          <p className="text-ui text-ink-2">
            {t(locale, "developers.githubSince", { date: formatLocaleDate(linked.createdAt, locale, { timeZone: "UTC" }) })}
          </p>
        </div>
      )}
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      {linked === null ? (
        <Button variant="primary" disabled={action.busy} onClick={() => void action.run(guard((passenger) => linkGithub(queryClient, passenger)))}>
          <Link2 aria-hidden="true" />
          {t(locale, "developers.githubLink")}
        </Button>
      ) : (
        <Button size="sm" disabled={action.busy} onClick={() => void action.run(guard(unlink))}>
          <Unlink aria-hidden="true" />
          {t(locale, "developers.githubUnlink")}
        </Button>
      )}
    </Card>
  );
}

interface PortalProps {
  readonly locale: Locale;
  readonly account: Account;
  readonly portal: BuilderPortal;
  readonly guard: Guard;
}

function Portal({ locale, account, portal: { github, apps }, guard }: PortalProps) {
  const queryClient = useQueryClient();
  const registering = useAction();
  const [fresh, setFresh] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const mayChange = !github.required || github.linked !== null;
  return (
    <div className="grid gap-6">
      <SignedInAs locale={locale} account={account} />
      {github.required && <GithubCard locale={locale} linked={github.linked} guard={guard} />}
      <section aria-labelledby="apps-heading" className="grid gap-4">
        <h2 id="apps-heading" tabIndex={-1} className="type-h3 text-ink">
          {t(locale, "developers.apps")}
        </h2>
        {deleted && (
          <Status live tone="good">
            {t(locale, "developers.deleted")}
          </Status>
        )}
        {apps.length === 0 && <p className="text-row text-ink-2">{t(locale, "developers.none")}</p>}
        {!mayChange && apps.length > 0 && <Status tone="ask">{t(locale, "developers.githubNeeded")}</Status>}
        <div className="grid items-start gap-6 lg:grid-cols-2">
          {apps.map((app) => (
            <DeveloperApp
              key={app.clientId}
              locale={locale}
              app={app}
              guard={guard}
              fresh={app.clientId === fresh}
              mayChange={mayChange}
              onDeleted={() => {
                setDeleted(true);
                document.getElementById("apps-heading")?.focus();
              }}
            />
          ))}
        </div>
      </section>
      {mayChange && apps.length < APPS_AT_MOST && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card render={<section aria-labelledby="new-heading" />} className="grid gap-5">
            <h2 id="new-heading" className="type-h3 text-ink">
              {t(locale, "developers.new")}
            </h2>
            {/* A new app empties the form. */}
            <DeveloperAppForm
              key={fresh}
              locale={locale}
              contactEmail={account.email ?? ""}
              action={registering}
              onSend={(details) =>
                guard(async (passenger) => {
                  const show = appShower(queryClient);
                  const app = await registerApp(passenger, details);
                  if (!show(app.clientId, app)) return;
                  setDeleted(false);
                  setFresh(app.clientId);
                })()
              }
            />
          </Card>
        </div>
      )}
    </div>
  );
}

const TONES = { linked: "good", cancelled: "quiet" } as const satisfies Partial<Record<GithubReturned, string>>;

/** Where builders register the apps that call the public API. */
export function DevelopersPage({ search: { github: returned } }: { readonly search: DevelopersSearch }) {
  const { locale, passengerFor, forgetReplaced } = useApp();
  const queryClient = useQueryClient();
  const { data: account, error: accountError } = useQuery(accountQuery);
  const signedIn = account !== undefined && account !== null;
  const { data: portal, error: portalError } = useQuery({ ...portalQuery, enabled: signedIn });
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (signedIn) setOver(false);
  }, [signedIn]);
  const change = (ended: boolean) => {
    setOver(ended);
    forgetReplaced();
    return sessionChanged(queryClient);
  };
  /** Runs an action, and shows the sign-in when the session turns out to be over, unless the page knew that already. */
  const guardFor = ({ userId }: Account): Guard => (action) => async () => {
    const stillHere = sameSession(queryClient);
    try {
      await action(passengerFor(userId));
    } catch (reason) {
      if (!(reason instanceof ApiError && reason.code === "unauthenticated")) throw reason;
      if (stillHere()) await change(true);
    }
  };
  const error = account === undefined ? accountError : signedIn && portal === undefined ? portalError : null;

  return (
    <Page title={t(locale, "developers.heading")} lead={t(locale, "developers.lead")}>
      <div className="grid gap-6">
        {returned !== undefined && (
          <Status live tone={returned in TONES ? TONES[returned as keyof typeof TONES] : "bad"}>
            {t(locale, `developers.back.${returned}`)}
          </Status>
        )}
        {error ? (
          <Problem locale={locale} error={error}>
            <Button size="sm" onClick={() => void change(false)} className="justify-self-start">
              {t(locale, "account.retry")}
            </Button>
          </Problem>
        ) : (
          account !== null && portal === undefined && <Status tone="busy">{t(locale, "developers.checking")}</Status>
        )}
        {account === null && (
          <>
            <Status live tone="ask">
              {t(locale, over ? "refusal.unauthenticated" : "developers.signInFirst")}
            </Status>
            <SignedOut locale={locale} onSignedIn={() => change(false)} />
          </>
        )}
        {signedIn && portal !== undefined && <Portal key={account.userId} locale={locale} account={account} portal={portal} guard={guardFor(account)} />}
      </div>
    </Page>
  );
}
