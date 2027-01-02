import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Unplug } from "lucide-react";
import { useState } from "react";
import { connectedAppsQuery, type Passenger, revokeApp } from "../lib/account.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status } from "@/components/ui/status";

/** The apps a passenger lets act for them, each with what it may do and a way to end it. */
export function ConnectedApps({ locale, passenger }: { readonly locale: Locale; readonly passenger: Passenger }) {
  const queryClient = useQueryClient();
  const { data: apps, error } = useQuery(connectedAppsQuery);
  const action = useAction();
  const [revoked, setRevoked] = useState<string | null>(null);
  const dated = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  const revoke = (clientId: string, name: string) => {
    setRevoked(null);
    void action.run(async () => {
      await revokeApp(passenger, clientId);
      setRevoked(name);
      await queryClient.invalidateQueries({ queryKey: connectedAppsQuery.queryKey });
    });
  };

  return (
    <Card className="grid content-start gap-5 lg:col-span-2" render={<section aria-labelledby="apps-heading" />}>
      <div>
        <h2 id="apps-heading" className="type-h3 text-ink">
          {t(locale, "saved.apps.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.apps.note")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      {apps !== undefined &&
        (apps.length === 0 ? (
          <p className="text-row text-ink-2">{t(locale, "saved.apps.none")}</p>
        ) : (
          <ul className="grid list-none divide-y divide-hairline p-0">
            {apps.map((app) => (
              <li key={app.clientId} className="grid justify-items-start gap-2 py-3">
                <div className="grid min-w-0 max-w-full">
                  <span className="text-row font-semibold wrap-anywhere text-ink">{app.name}</span>
                  {app.origins.map((origin) => (
                    <span key={origin} className="font-mono text-code wrap-anywhere text-ink-2">
                      {origin}
                    </span>
                  ))}
                  <span className="text-ui text-ink-2">
                    {t(locale, "saved.apps.granted", { date: dated.format(new Date(app.grantedAt)) })}
                  </span>
                </div>
                <div className="grid gap-1">
                  {app.scopes.map((scope) => (
                    <p key={scope} className="flex items-start gap-2 text-ui text-ink">
                      <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ink-3" />
                      {t(locale, `consent.scope.${scope}`)}
                    </p>
                  ))}
                </div>
                <Button
                  size="sm"
                  disabled={action.busy}
                  aria-label={t(locale, "saved.apps.revokeNamed", { name: app.name })}
                  onClick={() => revoke(app.clientId, app.name)}
                >
                  <Unplug aria-hidden="true" />
                  {t(locale, "saved.apps.revoke")}
                </Button>
              </li>
            ))}
          </ul>
        ))}
      {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
      {revoked !== null && (
        <Status live tone="good" className="min-w-0 wrap-anywhere">
          {t(locale, "saved.apps.revoked", { name: revoked })}
        </Status>
      )}
    </Card>
  );
}
